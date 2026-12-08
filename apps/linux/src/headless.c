#include "host.h"
#include <jsc/jsc.h>
#include <gio/gunixinputstream.h>
#include <stdio.h>
#include <errno.h>
#include <termios.h>
#include <unistd.h>

typedef struct {
    Host *host;
    GMainLoop *loop;
    JSCContext *context;
    GDataInputStream *input;
    GHashTable *timers;
    int exit_code;
    gboolean finished;
} Runner;

typedef struct { Runner *runner; JSCValue *callback; guint id; gboolean repeat; } Timer;

static void timer_free(gpointer data)
{
    Timer *timer = data;
    g_object_unref(timer->callback);
    g_free(timer);
}

static void timer_source_free(gpointer data)
{
    GSource *source = data;
    g_source_destroy(source);
    g_source_unref(source);
}

static gboolean run_timer(gpointer data)
{
    Timer *timer = data;
    g_autoptr(JSCValue) ignored = jsc_value_function_callv(timer->callback, 0, NULL);
    if (timer->repeat)
        return G_SOURCE_CONTINUE;
    g_hash_table_remove(timer->runner->timers, GUINT_TO_POINTER(timer->id));
    return G_SOURCE_REMOVE;
}

static guint add_timer(JSCValue *callback, guint delay, gboolean repeat, Runner *runner)
{
    Timer *timer = g_new(Timer, 1);
    GSource *source = g_timeout_source_new(delay);
    *timer = (Timer){.runner = runner, .callback = g_object_ref(callback), .repeat = repeat};
    g_source_set_callback(source, run_timer, timer, timer_free);
    timer->id = g_source_attach(source, NULL);
    g_hash_table_insert(runner->timers, GUINT_TO_POINTER(timer->id), source);
    return timer->id;
}

static void clear_timer(guint id, Runner *runner)
{
    g_hash_table_remove(runner->timers, GUINT_TO_POINTER(id));
}

static double monotonic_now(Runner *runner)
{
    return (g_get_monotonic_time() - runner->host->started) / 1000.0;
}

static void send_to_js(const char *json, gpointer data)
{
    g_autoptr(JSCValue) callback = data;
    g_autoptr(JSCValue) argument = jsc_value_new_string(jsc_value_get_context(callback), json);
    g_autoptr(JSCValue) ignored = jsc_value_function_callv(callback, 1, &argument);
}

static void native_request(const char *message, JSCValue *callback, Runner *runner)
{
    host_envelope(runner->host, message, send_to_js, g_object_ref(callback));
}

static void deliver_event(JsonObject *object, gpointer data)
{
    Runner *runner = data;
    g_autoptr(JsonNode) event = json_object_node(object);
    g_autofree char *json = json_to_string(event, FALSE);
    g_autoptr(JSCValue) callback = jsc_context_get_value(runner->context, "__hostEvent");
    g_autoptr(JSCValue) args = jsc_value_new_from_json(runner->context, json);
    g_autoptr(JSCValue) ignored = jsc_value_function_callv(callback, 1, &args);
}

static char *local_read(const char *path, gboolean from_stdin, Runner *runner)
{
    if (from_stdin) {
        g_autoptr(GByteArray) bytes = g_byte_array_new();
        guint8 buffer[16384];
        gsize size;
        while ((size = fread(buffer, 1, sizeof buffer, stdin)))
            g_byte_array_append(bytes, buffer, size);
        if (ferror(stdin)) {
            jsc_context_throw(runner->context, g_strerror(errno));
            return NULL;
        }
        return g_base64_encode(bytes->data, bytes->len);
    }
    g_autoptr(GError) error = NULL;
    g_autofree char *data = NULL;
    gsize size;
    if (!g_file_get_contents(path, &data, &size, &error)) {
        jsc_context_throw(runner->context, error->message);
        return NULL;
    }
    return g_base64_encode((const guint8 *)data, size);
}

static void local_write(const char *path, const char *text, Runner *runner)
{
    g_autoptr(GError) error = NULL;
    if (!g_file_set_contents_full(path, text, -1, G_FILE_SET_CONTENTS_CONSISTENT, 0600, &error))
        jsc_context_throw(runner->context, error->message);
}

static char *local_env(const char *name, Runner *runner G_GNUC_UNUSED)
{
    return g_strdup(g_getenv(name));
}

static void write_line(const char *text, gboolean error, gpointer data G_GNUC_UNUSED)
{
    FILE *stream = error ? stderr : stdout;
    fputs(text, stream);
    if (!g_str_has_suffix(text, "\n"))
        fputc('\n', stream);
    fflush(stream);
}

static void finish(int status, Runner *runner)
{
    runner->exit_code = status;
    runner->finished = TRUE;
    g_main_loop_quit(runner->loop);
}

static JSCValue *prompt(const char *question, gboolean secret, Runner *runner)
{
    fputs(question, stderr);
    fflush(stderr);
    struct termios original;
    gboolean hidden = FALSE;
    if (secret && tcgetattr(STDIN_FILENO, &original) == 0) {
        struct termios muted = original;
        muted.c_lflag &= ~ECHO;
        hidden = tcsetattr(STDIN_FILENO, TCSANOW, &muted) == 0;
    }
    g_autofree char *line = NULL;
    size_t capacity = 0;
    ssize_t size = getline(&line, &capacity, stdin);
    if (hidden) {
        tcsetattr(STDIN_FILENO, TCSANOW, &original);
        fputc('\n', stderr);
    }
    return size < 0 ? jsc_value_new_null(runner->context)
                    : jsc_value_new_string(runner->context, g_strchomp(line));
}

static void next_line(Runner *runner);

static void received_line(GObject *source, GAsyncResult *result, gpointer data)
{
    Runner *runner = data;
    g_autoptr(GError) error = NULL;
    g_autofree char *line = g_data_input_stream_read_line_finish_utf8(G_DATA_INPUT_STREAM(source), result,
        NULL, &error);
    if (!line) {
        if (error)
            write_line(error->message, TRUE, NULL);
        g_autoptr(JSCValue) callback = jsc_context_get_value(runner->context, "__inputEnded");
        g_autoptr(JSCValue) status = jsc_value_new_number(runner->context, error ? 1 : 0);
        g_autoptr(JSCValue) ignored = jsc_value_function_callv(callback, 1, &status);
        return;
    }
    next_line(runner);
    g_autoptr(JSCValue) callback = jsc_context_get_value(runner->context, "__message");
    g_autoptr(JSCValue) argument = jsc_value_new_string(runner->context, line);
    g_autoptr(JSCValue) ignored = jsc_value_function_callv(callback, 1, &argument);
}

static void next_line(Runner *runner)
{
    g_data_input_stream_read_line_async(runner->input, G_PRIORITY_DEFAULT, NULL, received_line, runner);
}

static gboolean eval_resource(JSCContext *context, const char *path)
{
    g_autoptr(GBytes) bytes = g_resources_lookup_data(path, G_RESOURCE_LOOKUP_FLAGS_NONE, NULL);
    gsize size;
    const char *source = g_bytes_get_data(bytes, &size);
    g_autoptr(JSCValue) ignored = jsc_context_evaluate_with_source_uri(context, source, size, path, 1);
    JSCException *exception = jsc_context_get_exception(context);
    if (exception) {
        g_printerr("%s: %s\n", path, jsc_exception_get_message(exception));
        return FALSE;
    }
    return TRUE;
}

static void add_function(Runner *runner, const char *name, GCallback fn, GType result,
                         unsigned count, GType *args)
{
    g_autoptr(JSCValue) function = jsc_value_new_functionv(runner->context, name, fn, runner,
        NULL, result, count, args);
    jsc_context_set_value(runner->context, name, function);
}

int headless_run(Host *host, int argc, char **argv)
{
    g_autoptr(JSCContext) context = jsc_context_new();
    g_autoptr(GMainLoop) loop = g_main_loop_new(NULL, FALSE);
    gboolean mcp = g_str_equal(argv[0], "mcp");
    host->mcp = mcp;
    g_autoptr(GInputStream) stream = mcp ? g_unix_input_stream_new(STDIN_FILENO, FALSE) : NULL;
    g_autoptr(GDataInputStream) input = stream ? g_data_input_stream_new(stream) : NULL;
    g_autoptr(GHashTable) timers = g_hash_table_new_full(g_direct_hash, g_direct_equal, NULL, timer_source_free);
    Runner runner = {.host = host, .loop = loop, .context = context, .input = input, .timers = timers};
    add_function(&runner, "__nativeRequest", G_CALLBACK(native_request), G_TYPE_NONE, 2,
        (GType[]){G_TYPE_STRING, JSC_TYPE_VALUE});
    add_function(&runner, "__write", G_CALLBACK(write_line), G_TYPE_NONE, 2,
        (GType[]){G_TYPE_STRING, G_TYPE_BOOLEAN});
    add_function(&runner, "__localRead", G_CALLBACK(local_read), G_TYPE_STRING, 2,
        (GType[]){G_TYPE_STRING, G_TYPE_BOOLEAN});
    add_function(&runner, "__localWrite", G_CALLBACK(local_write), G_TYPE_NONE, 2,
        (GType[]){G_TYPE_STRING, G_TYPE_STRING});
    add_function(&runner, "__localEnv", G_CALLBACK(local_env), G_TYPE_STRING, 1,
        (GType[]){G_TYPE_STRING});
    add_function(&runner, "__prompt", G_CALLBACK(prompt), JSC_TYPE_VALUE, 2,
        (GType[]){G_TYPE_STRING, G_TYPE_BOOLEAN});
    add_function(&runner, "__finish", G_CALLBACK(finish), G_TYPE_NONE, 1, (GType[]){G_TYPE_INT});
    add_function(&runner, "__readyForInput", G_CALLBACK(next_line), G_TYPE_NONE, 0, NULL);
    add_function(&runner, "__addTimer", G_CALLBACK(add_timer), G_TYPE_UINT, 3,
        (GType[]){JSC_TYPE_VALUE, G_TYPE_UINT, G_TYPE_BOOLEAN});
    add_function(&runner, "__clearTimer", G_CALLBACK(clear_timer), G_TYPE_NONE, 1, (GType[]){G_TYPE_UINT});
    add_function(&runner, "__monotonicNow", G_CALLBACK(monotonic_now), G_TYPE_DOUBLE, 0, NULL);
#if APP_DEBUG
    if (host->simulator_base) {
        g_autoptr(JSCValue) base = jsc_value_new_string(context, host->simulator_base);
        jsc_context_set_value(context, "__sjSimulatorBase", base);
    }
#endif
    JsonArray *arguments = json_array_new();
    for (int i = 0; i < argc; i++)
        json_array_add_string_element(arguments, argv[i]);
    g_autoptr(JsonNode) array = json_array_node(arguments);
    g_autofree char *serialized = json_to_string(array, FALSE);
    g_autoptr(JSCValue) args = jsc_value_new_from_json(context, serialized);
    jsc_context_set_value(context, "__argv", args);
    if (!eval_resource(context, ASSETS "/timers.js") || !eval_resource(context, ASSETS "/transport.js") ||
        !eval_resource(context, ASSETS "/headless.js") || !eval_resource(context, ASSETS "/core.iife.js"))
        return 1;
    host->storage_event = deliver_event;
    host->storage_event_data = &runner;
    g_autoptr(GDBusConnection) bus = mcp ? g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL) : NULL;
    guint watch = bus ? storage_watch(bus, deliver_event, &runner) : 0;
    g_autoptr(JSCValue) start = jsc_context_get_value(context, "__start");
    g_autoptr(JSCValue) flag = jsc_value_new_boolean(context, mcp);
    g_autoptr(JSCValue) started = jsc_value_function_callv(start, 1, &flag);
    if (!runner.finished)
        g_main_loop_run(loop);
    if (watch)
        g_dbus_connection_signal_unsubscribe(bus, watch);
    host_drain_storage();
    g_clear_object(&host->session);
    return runner.exit_code;
}
