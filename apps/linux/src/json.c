#include "host.h"

JsonNode *json_string(const char *text)
{
    return json_node_init_string(json_node_alloc(), text);
}

JsonNode *json_bytes(GBytes *bytes)
{
    gsize size;
    const guint8 *data = g_bytes_get_data(bytes, &size);
    g_autofree char *encoded = g_base64_encode(data, size);
    return json_string(encoded);
}

JsonNode *json_object_node(JsonObject *object)
{
    JsonNode *node = json_node_new(JSON_NODE_OBJECT);
    json_node_take_object(node, object);
    return node;
}

JsonNode *json_array_node(JsonArray *array)
{
    JsonNode *node = json_node_new(JSON_NODE_ARRAY);
    json_node_take_array(node, array);
    return node;
}

const char *node_string(JsonNode *node)
{
    return node && json_node_get_value_type(node) == G_TYPE_STRING ? json_node_get_string(node) : NULL;
}

JsonObject *node_object(JsonNode *node)
{
    return node && JSON_NODE_HOLDS_OBJECT(node) ? json_node_get_object(node) : NULL;
}

JsonArray *node_array(JsonNode *node)
{
    return node && JSON_NODE_HOLDS_ARRAY(node) ? json_node_get_array(node) : NULL;
}

gint64 node_int(JsonNode *node)
{
    return node && json_node_get_value_type(node) == G_TYPE_INT64 ? json_node_get_int(node) : 0;
}

gboolean node_bool(JsonNode *node)
{
    return node && json_node_get_value_type(node) == G_TYPE_BOOLEAN && json_node_get_boolean(node);
}

JsonNode *member(JsonObject *object, const char *key)
{
    return object ? json_object_get_member(object, key) : NULL;
}

JsonNode *arg(JsonArray *args, guint index)
{
    return args && index < json_array_get_length(args) ? json_array_get_element(args, index) : NULL;
}

void host_fail(HostReply reply, gpointer data, HostCode code, const char *message)
{
    g_autoptr(GError) error = g_error_new_literal(HOST_ERROR, code, message);
    reply(NULL, error, data);
}

void reply_string(HostReply reply, gpointer data, const char *text)
{
    g_autoptr(JsonNode) node = json_string(text);
    reply(node, NULL, data);
}
