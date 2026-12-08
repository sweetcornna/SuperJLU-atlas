package io.github.sweetcornna.superjlu;

import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class WireJson {
    static JSONObject object(Object... pairs) {
        var data = new JSONObject();
        try {
            for (int i = 0; i < pairs.length; i += 2) {
                data.put((String) pairs[i], pairs[i + 1]);
            }
        } catch (JSONException e) {
            throw new IllegalArgumentException(e);
        }
        return data;
    }

    static String encode(Object value) {
        String array = new JSONArray().put(value).toString();
        return array.substring(1, array.length() - 1);
    }

    static byte[] bytes(String base64) {
        return Base64.decode(base64, Base64.DEFAULT);
    }

    static String base64(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.NO_WRAP);
    }
}
