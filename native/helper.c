#include <dirent.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

/*
 * Bookmark Atlas Helper
 *
 * macOS decides who is *responsible* for a file access and checks that app's
 * permissions. Inside a terminal, the terminal is responsible, so reading
 * another app's data (a browser's bookmarks and cookies) needs the terminal to
 * hold Full Disk Access. Launched as its own bundle, this helper is responsible
 * for itself, so the permission is asked of it once and the terminal is left out
 * of it entirely.
 *
 * It does as little as possible: copy a file, or list a directory. Every parse
 * stays in the TypeScript that already does it, because a second implementation
 * of the browser formats is how the two halves drift apart.
 *
 * argv: <report-path> <copy|list|put> <args...>
 * `open -W` waits for the app to exit, and gives no exit status, so the result
 * comes back through the report file instead.
 */

/*
 * Where the helper is allowed to work.
 *
 * Without this, a process holding Full Disk Access on the user's behalf is an
 * oracle: any program running as the user can launch this app and ask it to copy
 * any protected file anywhere, which is exactly the permission nobody wants to
 * hand out. So it reads only from the user's own Library and writes only into
 * this app's data directory — the narrowest pair that still does the job.
 */
static const char *home_path(void) {
    const char *home = getenv("HOME");
    return home ? home : "";
}

static int starts_with(const char *path, const char *prefix) {
    return prefix[0] != '\0' && strncmp(path, prefix, strlen(prefix)) == 0;
}

/** The one directory this helper may create files in. */
static int is_data_path(const char *path) {
    char root[PATH_MAX];
    if (snprintf(root, sizeof root, "%s/Library/Application Support/bookmark-atlas/", home_path()) >=
        (int)sizeof root)
        return 0;
    return starts_with(path, root);
}

/** Browser data always lives under the user's Library, and nothing else may be read. */
static int is_library_path(const char *path) {
    char root[PATH_MAX];
    if (snprintf(root, sizeof root, "%s/Library/", home_path()) >= (int)sizeof root) return 0;
    return starts_with(path, root);
}

static void fail(FILE *report, const char *what) {
    fprintf(report, "status error\nmessage %s: %s\n", what, strerror(errno));
}

static void do_copy(FILE *report, const char *source, const char *destination) {
    if (!is_library_path(source) || !is_data_path(destination)) {
        fprintf(report, "status error\nmessage refusing to copy outside the app's own folders\n");
        return;
    }
    FILE *in = fopen(source, "rb");
    if (!in) {
        fail(report, source);
        return;
    }
    FILE *out = fopen(destination, "wb");
    if (!out) {
        fclose(in);
        fail(report, destination);
        return;
    }

    char buffer[65536];
    size_t read;
    long total = 0;
    int write_failed = 0;
    while ((read = fread(buffer, 1, sizeof buffer, in)) > 0) {
        if (fwrite(buffer, 1, read, out) != read) {
            write_failed = 1;
            break;
        }
        total += (long)read;
    }
    int read_failed = ferror(in);
    fclose(in);
    if (fclose(out) != 0) write_failed = 1;

    if (write_failed) {
        fprintf(report, "status error\nmessage could not write %s\n", destination);
        return;
    }
    if (read_failed) {
        fail(report, source);
        return;
    }
    fprintf(report, "status ok\nbytes %ld\n", total);
}

/*
 * The only verb that changes anything outside this app's own folders.
 *
 * It is fenced to one shape of path: a Chromium bookmarks file inside a browser
 * profile. A helper holding Full Disk Access must not be a general-purpose
 * writer, and pruning a bookmark is the only thing this app needs to write.
 */
static int is_chromium_bookmarks(const char *path) {
    static const char *roots[] = {
        "BraveSoftware/Brave-Browser",
        "Google/Chrome",
        "Chromium",
        "Microsoft Edge",
        "Vivaldi",
        "Opera",
    };
    const char *base = strrchr(path, '/');
    if (!base || strcmp(base, "/Bookmarks") != 0) return 0;
    if (!strstr(path, "/Library/Application Support/")) return 0;
    for (size_t i = 0; i < sizeof roots / sizeof roots[0]; i++) {
        if (strstr(path, roots[i])) return 1;
    }
    return 0;
}

static void do_put(FILE *report, const char *source, const char *destination) {
    if (!is_data_path(source)) {
        fprintf(report, "status error\nmessage refusing to read outside the app's own folders\n");
        return;
    }
    // A fence checked against the path as typed is a fence a ".." walks through,
    // so the destination is resolved first and checked as the system sees it.
    char resolved[PATH_MAX];
    if (!realpath(destination, resolved)) {
        fail(report, destination);
        return;
    }
    destination = resolved;
    if (!is_chromium_bookmarks(destination)) {
        fprintf(report, "status error\nmessage refusing to write %s\n", destination);
        return;
    }
    char partial[PATH_MAX];
    if (snprintf(partial, sizeof partial, "%s.atlas-partial", destination) >= (int)sizeof partial) {
        fprintf(report, "status error\nmessage path too long\n");
        return;
    }

    FILE *in = fopen(source, "rb");
    if (!in) {
        fail(report, source);
        return;
    }
    FILE *out = fopen(partial, "wb");
    if (!out) {
        fclose(in);
        fail(report, partial);
        return;
    }

    char buffer[65536];
    size_t read_bytes;
    long total = 0;
    int write_failed = 0;
    while ((read_bytes = fread(buffer, 1, sizeof buffer, in)) > 0) {
        if (fwrite(buffer, 1, read_bytes, out) != read_bytes) {
            write_failed = 1;
            break;
        }
        total += (long)read_bytes;
    }
    int read_failed = ferror(in);
    fclose(in);
    // On disk before the rename, so a crash leaves the old file intact rather
    // than a bookmarks file that is present and empty.
    if (fflush(out) != 0) write_failed = 1;
    if (fsync(fileno(out)) != 0) write_failed = 1;
    if (fclose(out) != 0) write_failed = 1;

    if (write_failed || read_failed) {
        remove(partial);
        fprintf(report, "status error\nmessage could not write %s\n", destination);
        return;
    }
    if (rename(partial, destination) != 0) {
        remove(partial);
        fail(report, destination);
        return;
    }
    fprintf(report, "status ok\nbytes %ld\n", total);
}

static void do_list(FILE *report, const char *directory) {
    DIR *handle = opendir(directory);
    if (!handle) {
        fail(report, directory);
        return;
    }
    fprintf(report, "status ok\n");
    struct dirent *entry;
    int count = 0;
    while ((entry = readdir(handle)) != NULL) {
        if (entry->d_name[0] == '.') continue;
        fprintf(report, "entry %s\n", entry->d_name);
        count += 1;
    }
    closedir(handle);
    fprintf(report, "count %d\n", count);
}

int main(int argc, char **argv) {
    if (argc < 3) return 2;
    const char *report_path = argv[1];
    const char *command = argv[2];

    // The caller names this file, so it must not be a way to create one elsewhere.
    if (!is_data_path(report_path)) return 3;

    FILE *report = fopen(report_path, "w");
    if (!report) return 1;

    const char *bundle = getenv("__CFBundleIdentifier");
    fprintf(report, "app %s\n", bundle ? bundle : "none");

    if (strcmp(command, "copy") == 0 && argc >= 5) {
        do_copy(report, argv[3], argv[4]);
    } else if (strcmp(command, "put") == 0 && argc >= 5) {
        do_put(report, argv[3], argv[4]);
    } else if (strcmp(command, "list") == 0 && argc >= 4) {
        do_list(report, argv[3]);
    } else {
        fprintf(report, "status error\nmessage unknown command\n");
    }

    fclose(report);
    return 0;
}
