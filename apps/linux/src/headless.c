#include "host.h"
#include <jsc/jsc.h>
#include <gio/gunixinputstream.h>
#include <stdio.h>
#include <termios.h>
#include <unistd.h>

typedef struct {
    Host *host;
    GMainLoop *loop;
    JSCContext *context;
    GDataInputStream *input;
    int exit_code;
    gboolean finished;
} Runner;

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

static char *prompt(const char *question, gboolean secret, gpointer data G_GNUC_UNUSED)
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
    char *line = NULL;
    size_t capacity = 0;
    ssize_t size = getline(&line, &capacity, stdin);
    if (hidden) {
        tcsetattr(STDIN_FILENO, TCSANOW, &original);
        fputc('\n', stderr);
    }
    if (size < 0) {
        g_free(line);
        return g_strdup("");
    }
    return g_strchomp(line);
}

static void received_line(GObject *source, GAsyncResult *result, gpointer data)
{
    Runner *runner = data;
    g_autoptr(GError) error = NULL;
    g_autofree char *line = g_data_input_stream_read_line_finish_utf8(G_DATA_INPUT_STREAM(source), result,
        NULL, &error);
    if (!line) {
        if (error)
            write_line(error->message, TRUE, NULL);
        finish(error ? 1 : 0, runner);
        return;
    }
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
    g_autoptr(GInputStream) stream = mcp ? g_unix_input_stream_new(STDIN_FILENO, FALSE) : NULL;
    g_autoptr(GDataInputStream) input = stream ? g_data_input_stream_new(stream) : NULL;
    Runner runner = {.host = host, .loop = loop, .context = context, .input = input};
    add_function(&runner, "__nativeRequest", G_CALLBACK(native_request), G_TYPE_NONE, 2,
        (GType[]){G_TYPE_STRING, JSC_TYPE_VALUE});
    add_function(&runner, "__write", G_CALLBACK(write_line), G_TYPE_NONE, 2,
        (GType[]){G_TYPE_STRING, G_TYPE_BOOLEAN});
    add_function(&runner, "__prompt", G_CALLBACK(prompt), G_TYPE_STRING, 2,
        (GType[]){G_TYPE_STRING, G_TYPE_BOOLEAN});
    add_function(&runner, "__finish", G_CALLBACK(finish), G_TYPE_NONE, 1, (GType[]){G_TYPE_INT});
    add_function(&runner, "__readyForInput", G_CALLBACK(next_line), G_TYPE_NONE, 0, NULL);
    JsonArray *arguments = json_array_new();
    for (int i = 0; i < argc; i++)
        json_array_add_string_element(arguments, argv[i]);
    g_autoptr(JsonNode) array = json_array_node(arguments);
    g_autofree char *serialized = json_to_string(array, FALSE);
    g_autoptr(JSCValue) args = jsc_value_new_from_json(context, serialized);
    jsc_context_set_value(context, "__argv", args);
    if (!eval_resource(context, ASSETS "/transport.js") || !eval_resource(context, ASSETS "/headless.js") ||
        !eval_resource(context, ASSETS "/core.iife.js"))
        return 1;
    g_autoptr(JSCValue) start = jsc_context_get_value(context, "__start");
    g_autoptr(JSCValue) flag = jsc_value_new_boolean(context, mcp);
    g_autoptr(JSCValue) started = jsc_value_function_callv(start, 1, &flag);
    if (!runner.finished)
        g_main_loop_run(loop);
    g_clear_object(&host->session);
    return runner.exit_code;
}
