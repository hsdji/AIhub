package com.noetix.aihub;

import android.content.*;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import java.io.*;

/** Only two app-owned temporary files are exposed through explicit URI grants. */
public class ShareProvider extends ContentProvider {
  public boolean onCreate() {
    return true;
  }

  private File file(Uri uri) throws FileNotFoundException {
    String name = uri.getLastPathSegment();
    if (!"camera.jpg".equals(name)
        && !"document.pdf".equals(name)
        && !"document.md".equals(name)
        && !"document.srt".equals(name)
        && !"document.db".equals(name)) throw new FileNotFoundException();
    File folder = new File(getContext().getCacheDir(), "shared");
    folder.mkdirs();
    return new File(folder, name);
  }

  public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
    if (!"camera.jpg".equals(uri.getLastPathSegment()) && !"r".equals(mode))
      throw new FileNotFoundException();
    return ParcelFileDescriptor.open(
        file(uri),
        "r".equals(mode)
            ? ParcelFileDescriptor.MODE_READ_ONLY
            : ParcelFileDescriptor.MODE_READ_WRITE
                | ParcelFileDescriptor.MODE_CREATE
                | ParcelFileDescriptor.MODE_TRUNCATE);
  }

  public String getType(Uri uri) {
    String name = uri.getLastPathSegment();
    if ("camera.jpg".equals(name)) return "image/jpeg";
    if ("document.db".equals(name)) return "application/octet-stream";
    if ("document.md".equals(name)) return "text/markdown";
    return "document.srt".equals(name) ? "application/x-subrip" : "application/pdf";
  }

  public Cursor query(Uri uri, String[] p, String s, String[] a, String o) {
    try {
      File f = file(uri);
      MatrixCursor c = new MatrixCursor(new String[] {"_display_name", "_size"});
      c.addRow(new Object[] {f.getName(), f.length()});
      return c;
    } catch (Exception e) {
      return null;
    }
  }

  public Uri insert(Uri u, ContentValues v) {
    throw new UnsupportedOperationException();
  }

  public int delete(Uri u, String s, String[] a) {
    throw new UnsupportedOperationException();
  }

  public int update(Uri u, ContentValues v, String s, String[] a) {
    throw new UnsupportedOperationException();
  }
}
