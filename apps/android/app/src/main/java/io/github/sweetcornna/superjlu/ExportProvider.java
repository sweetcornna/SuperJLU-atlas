package io.github.sweetcornna.superjlu;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.UUID;

public final class ExportProvider extends ContentProvider {
    static Uri prepare(Context context, String name, String mime, byte[] data) throws IOException {
        String id = UUID.randomUUID().toString();
        File target = new File(context.getCacheDir(), "exports/" + id);
        if (!target.getParentFile().isDirectory() && !target.getParentFile().mkdirs()) {
            throw new IOException("无法创建分享目录");
        }
        try (var output = new java.io.FileOutputStream(target)) {
            output.write(data);
        }
        return new Uri.Builder().scheme("content").authority(context.getPackageName() + ".exports")
                .appendPath(id).appendPath(name).appendQueryParameter("type", mime).build();
    }

    private File file(Uri uri) throws FileNotFoundException {
        var parts = uri.getPathSegments();
        if (parts.size() != 2 || !parts.get(0).matches("[a-f0-9-]{36}")) throw new FileNotFoundException();
        File file = new File(getContext().getCacheDir(), "exports/" + parts.get(0));
        if (!file.isFile()) throw new FileNotFoundException();
        return file;
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return uri.getQueryParameter("type"); }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        String[] columns = projection == null ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection;
        var cursor = new MatrixCursor(columns, 1);
        File item;
        try {
            item = file(uri);
        } catch (FileNotFoundException missing) {
            return cursor;
        }
        Object[] row = new Object[columns.length];
        for (int i = 0; i < columns.length; i++) {
            row[i] = switch (columns[i]) {
                case OpenableColumns.DISPLAY_NAME -> uri.getLastPathSegment();
                case OpenableColumns.SIZE -> item.length();
                default -> null;
            };
        }
        cursor.addRow(row);
        return cursor;
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
