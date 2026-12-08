#include "host.h"
#include "allowlist.h"
#include <string.h>

static gboolean host_allowed(const char *name, gboolean debug)
{
    if (debug && g_str_equal(name, "127.0.0.1"))
        return TRUE;
    for (guint i = 0; i < G_N_ELEMENTS(allowed_hosts); i++) {
        const char *rule = allowed_hosts[i];
        if (rule[0] == '*' ? (strlen(name) > strlen(rule + 1) && g_str_has_suffix(name, rule + 1))
                           : g_str_equal(name, rule))
            return TRUE;
    }
    return FALSE;
}

gboolean http_url_allowed(const char *url, gboolean debug)
{
    g_autoptr(GUri) uri = url ? g_uri_parse(url, G_URI_FLAGS_ENCODED, NULL) : NULL;
    if (!uri || !g_uri_get_host(uri) || g_uri_get_userinfo(uri))
        return FALSE;
    const char *scheme = g_uri_get_scheme(uri);
    if (!g_str_equal(scheme, "http") && !g_str_equal(scheme, "https"))
        return FALSE;
    g_autofree char *name = g_ascii_strdown(g_uri_get_host(uri), -1);
    return host_allowed(name, debug);
}

typedef struct {
    SoupMessage *message;
    GCancellable *cancel;
    guint timer;
    gint64 start;
    gint64 headers;
    char *url;
    HostReply reply;
    gpointer data;
} Http;

static gboolean deadline(gpointer data)
{
    Http *http = data;
    http->timer = 0;
    g_cancellable_cancel(http->cancel);
    return G_SOURCE_REMOVE;
}

static void got_headers(SoupMessage *message G_GNUC_UNUSED, Http *http)
{
    http->headers = g_get_monotonic_time();
}

static void finished(GObject *session, GAsyncResult *result, gpointer data)
{
    g_autofree Http *http = data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GBytes) body = soup_session_send_and_read_finish(SOUP_SESSION(session), result, &error);
    if (http->timer)
        g_source_remove(http->timer);
    if (!body) {
        HostCode code = NETWORK;
        if (g_cancellable_is_cancelled(http->cancel) || g_error_matches(error, G_IO_ERROR, G_IO_ERROR_TIMED_OUT))
            code = TIMEOUT;
        else if (error->domain == G_TLS_ERROR)
            code = TLS;
        host_fail(http->reply, http->data, code, error->message);
    } else {
        JsonObject *response = json_object_new();
        json_object_set_int_member(response, "status", soup_message_get_status(http->message));
        json_object_set_string_member(response, "url", http->url);
        json_object_set_member(response, "body", json_bytes(body));
        JsonArray *headers = json_array_new();
        SoupMessageHeadersIter iter;
        const char *name, *value;
        soup_message_headers_iter_init(&iter, soup_message_get_response_headers(http->message));
        while (soup_message_headers_iter_next(&iter, &name, &value)) {
            JsonArray *pair = json_array_new();
            g_autofree char *lower = g_ascii_strdown(name, -1);
            g_autofree char *utf8 = g_utf8_make_valid(value, -1);
            json_array_add_string_element(pair, lower);
            json_array_add_string_element(pair, utf8);
            json_array_add_array_element(headers, pair);
        }
        json_object_set_array_member(response, "headers", headers);
        JsonObject *timing = json_object_new();
        json_object_set_double_member(timing, "totalMs", (g_get_monotonic_time() - http->start) / 1000.0);
        if (http->headers)
            json_object_set_double_member(timing, "ttfbMs", (http->headers - http->start) / 1000.0);
        json_object_set_object_member(response, "timing", timing);
        g_autoptr(JsonNode) node = json_object_node(response);
        http->reply(node, NULL, http->data);
    }
    g_object_unref(http->message);
    g_object_unref(http->cancel);
    g_free(http->url);
}

void http_request(Host *host, JsonObject *req, HostReply reply, gpointer data)
{
    const char *url = node_string(member(req, "url"));
    const char *method = node_string(member(req, "method"));
    gint64 timeout = node_int(member(req, "timeoutMs"));
    JsonArray *headers = node_array(member(req, "headers"));
    if (!http_url_allowed(url, APP_DEBUG) || !method ||
        !(g_str_equal(method, "GET") || g_str_equal(method, "HEAD") || g_str_equal(method, "POST")) ||
        !headers || timeout <= 0 || timeout > G_MAXUINT) {
        host_fail(reply, data, DENIED, "Invalid or disallowed HTTP request");
        return;
    }
    g_autoptr(SoupMessage) message = soup_message_new(method, url);
    soup_message_add_flags(message, SOUP_MESSAGE_NO_REDIRECT);
    const char *encoded = node_string(member(req, "body"));
    if (encoded) {
        gsize size;
        guint8 *bytes = g_base64_decode(encoded, &size);
        g_autoptr(GBytes) body = g_bytes_new_take(bytes, size);
        soup_message_set_request_body_from_bytes(message, NULL, body);
    }
    SoupMessageHeaders *out = soup_message_get_request_headers(message);
    for (guint i = 0; i < json_array_get_length(headers); i++) {
        JsonArray *pair = node_array(arg(headers, i));
        const char *name = node_string(arg(pair, 0));
        const char *value = node_string(arg(pair, 1));
        if (!name || !*name || !value || strpbrk(value, "\r\n") ||
            strspn(name, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&'*+-.^_`|~") != strlen(name) ||
            !g_ascii_strcasecmp(name, "Host") || !g_ascii_strcasecmp(name, "Content-Length") ||
            !g_ascii_strcasecmp(name, "Transfer-Encoding")) {
            host_fail(reply, data, DENIED, "Invalid or transport-controlled HTTP header");
            return;
        }
        soup_message_headers_append(out, name, value);
    }
    if (!host->session)
        host->session = g_object_new(SOUP_TYPE_SESSION, "timeout", 0, NULL);
    Http *http = g_new0(Http, 1);
    *http = (Http){.message = g_steal_pointer(&message), .cancel = g_cancellable_new(),
        .start = g_get_monotonic_time(), .url = g_strdup(url), .reply = reply, .data = data};
    http->timer = g_timeout_add((guint)timeout, deadline, http);
    g_signal_connect(http->message, "got-headers", G_CALLBACK(got_headers), http);
    soup_session_send_and_read_async(host->session, http->message, G_PRIORITY_DEFAULT,
                                     http->cancel, finished, http);
}
