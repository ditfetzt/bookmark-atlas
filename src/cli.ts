#!/usr/bin/env node
import { atlasDataDir, databasePath, openDatabase, pruneOrphanResources, refreshResourceFts, type AtlasDatabase } from "./db.ts";
import { syncGitHubStars } from "./github.ts";
import { getResource, searchResources, type SearchResult } from "./search.ts";
import { recall, relatedResources } from "./recall.ts";
import { collectStage } from "./stage.ts";
import { enrichGitHubReadmes, enrichWebPages } from "./enrich.ts";
import { importXJsonFile, repairXPosts } from "./x.ts";
import { collectXBookmarks } from "./collector.ts";
import { BROWSER_PROVIDERS, browserContributions, discoverBrowserSources, distinctBookmarkPages, isBrowserInstalled, readBrowserSource, syncBrowserBookmarks } from "./browsers.ts";
import { atlasConfigPath, readConfig, writeConfig } from "./config.ts";
import { startXCaptureServer } from "./receiver.ts";
import { startMcpServer } from "./mcp.ts";
import { explainFailure, explanationTitle } from "./explain.ts";
import {
  accent,
  bad,
  bold,
  clip,
  dim,
  fields,
  good,
  heading,
  isInteractive,
  plural,
  rule,
} from "./output.ts";
import { runSetup } from "./setup.ts";
import { createReporter } from "./progress.ts";
import { disableSchedule, enableSchedule, scheduleLogPath, schedulePlistPath, scheduleState, stableNodePath } from "./schedule.ts";
import { hideUnreadable, listUnreadable, type UnreadableGroup } from "./unreadable.ts";
import {
  renderBrowserPruneText,
  renderBrowsersText,
  renderCountsText,
  renderPruneText,
  renderRecallText,
  renderResourceText,
  renderSearchText,
  renderStatusText,
  renderStepsText,
  renderUnreadableText,
  UNREADABLE_LABELS,
} from "./text.ts";
import { pruneBrowsers } from "./browserprune.ts";
import { installExtensionHost } from "./extension.ts";

function optionValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

// Only these flags consume the next argument. Boolean flags (--stage, --fast,
// --clear, ...) must not swallow the positional text that follows.
const VALUE_FLAGS = new Set([
  "--limit",
  "--repo",
  "--account",
  "--concurrency",
  "--port",
  "--browser",
  "--profile",
  "--enable",
]);

function positional(args: string[]): string[] {
  const result: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === undefined) break;
    if (argument.startsWith("--")) {
      if (VALUE_FLAGS.has(argument)) index += 1;
      continue;
    }
    result.push(argument);
  }
  return result;
}

export /**
 * Run one long step behind a spinner. On a terminal the reader sees it working;
 * in a pipe nothing is written to stdout and the command prints its summary.
 */
async function reported<T>(label: string, work: () => Promise<T>, detail: (result: T) => string): Promise<T> {
  const report = createReporter();
  report.start(label);
  try {
    const result = await work();
    report.end(true, `${label} — ${detail(result)}`);
    report.finish();
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report.end(false, `${label} — ${explanationTitle(message)}`);
    report.finish();
    throw error;
  }
}

/**
 * `setup` and `sync all`: steps reported live on a terminal, or as a block when
 * the output is going into a log. Returns the text to print, which is empty when
 * the reporter already printed it.
 */
async function reportSetup(db: AtlasDatabase, title: string, options: { limit?: number }): Promise<string> {
  const report = createReporter();
  const startedAt = Date.now();
  const steps = await runSetup(db, {
    ...options,
    onStart: (label) => report.start(label),
    onStep: (step) => report.end(step.ok, `${step.label} — ${step.detail}`),
  });
  if (!isInteractive) return renderStepsText(title, steps);
  const failed = steps.filter((step) => !step.ok).length;
  const took = `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
  report.finish(
    failed === 0
      ? `  ${good("✓")} ${bold(title)} ${dim("finished in")} ${bold(took)}`
      : `  ${bad("!")} ${bold(title)} ${dim(`${plural(failed, "step")} could not finish · ${took}`)}`,
  );
  return "";
}

function printHelp(): void {
  console.log(`Bookmark Atlas — everything you saved, in one searchable place

The command is  atlas  (or  bookmark-atlas , if you prefer to be explicit).

First time?
  bookmark-atlas setup
      Finds your browsers, brings in your GitHub stars, X bookmarks and browser
      bookmarks, reads the pages and fetches the pictures. One line per step.

Where am I?
  bookmark-atlas status            what is saved, and when it was last updated
  bookmark-atlas search <words>    find something

Usage:
  bookmark-atlas setup [--limit N]
  bookmark-atlas sync all              everything, in one pass (what the scheduler runs)
  bookmark-atlas schedule [on|off]     background sync: off unless you switch it on
  bookmark-atlas sync github [--limit N] [--account NAME]
  bookmark-atlas sync browsers [--browser NAME] [--profile NAME] [--limit N]
  bookmark-atlas browsers
  bookmark-atlas browsers --enable NAME,NAME | --enable all | --enable none
  bookmark-atlas enrich github-readmes [--limit N] [--concurrency N] [--refresh]
  bookmark-atlas enrich web-pages [--limit N] [--concurrency N] [--refresh] [--failed] [--render]
  bookmark-atlas enrich x-posts
  bookmark-atlas import x-json <file> [--account NAME] [--reconcile]
  bookmark-atlas collect x [--account NAME] [--full] [--fast] [--keep-export]
  bookmark-atlas capture x [--port N]
  bookmark-atlas search <query> [--limit N]
  bookmark-atlas recall <task> [--repo PATH] [--limit N] [--stage]
  bookmark-atlas related <resource-id> [--limit N]
  bookmark-atlas get <resource-id> [--content]
  bookmark-atlas note <resource-id> <text...> [--clear]
  bookmark-atlas status [--json]
  bookmark-atlas unreadable [--remove gone|unreachable|refused|all]
  bookmark-atlas prune [--dry-run] [--browsers]
  bookmark-atlas extension install   browser add-on, so no Full Disk Access is needed
  bookmark-atlas mcp

Environment:
  BOOKMARK_ATLAS_DB              SQLite path (default: ${databasePath()})
  BOOKMARK_ATLAS_DATA_DIR        Data directory (default: ${atlasDataDir()})
  BOOKMARK_ATLAS_GITHUB_TOKEN    GitHub token (falls back to GH_TOKEN or gh auth token)
  BOOKMARK_ATLAS_TWEETXVAULT_BIN TweetXVault executable (default: tweetxvault)
  BOOKMARK_ATLAS_X_CAPTURE_TOKEN Required token for the local browser capture receiver
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];
  if (!command || command === "help" || command === "--help") {
    printHelp();
    return;
  }

  const db = openDatabase(databasePath());
  try {
    if (command === "collect" && args[1] === "x") {
      const account = optionValue(args, "--account");
      const result = await reported(
        "X bookmarks",
        async () => collectXBookmarks(db, {
        ...(account ? { account } : {}),
        full: args.includes("--full"),
        fast: args.includes("--fast"),
          keepExport: args.includes("--keep-export"),
        }),
        (imported) => `${imported.imported} new · ${imported.updated} updated`,
      );
      if (isInteractive && !args.includes("--json")) return;
      console.log(
        isInteractive && !args.includes("--json")
          ? renderCountsText("X bookmarks", [
              [result.imported, "new"],
              [result.updated, "updated"],
              [result.removed, "removed"],
            ])
          : JSON.stringify(result, null, 2),
      );
      return;
    }

    if (command === "capture" && args[1] === "x") {
      const token = process.env.BOOKMARK_ATLAS_X_CAPTURE_TOKEN;
      if (!token) throw new Error("Set BOOKMARK_ATLAS_X_CAPTURE_TOKEN before starting capture x");
      const rawPort = optionValue(args, "--port");
      const port = rawPort ? Number.parseInt(rawPort, 10) : 41009;
      if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("--port must be between 1 and 65535");
      const capture = await startXCaptureServer({ db, token, port });
      console.log(JSON.stringify({ listening: capture.address, endpoints: ["/session/start", "/session/batch", "/session/complete"] }, null, 2));
      await new Promise<void>((resolve, reject) => {
        const stop = () => capture.close().then(resolve, reject);
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      return;
    }

    if (command === "mcp") {
      await startMcpServer(db);
      return;
    }

    if (command === "sync" && args[1] === "github") {
      const rawLimit = optionValue(args, "--limit");
      const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
      if (rawLimit && (!Number.isFinite(limit) || (limit ?? 0) < 1)) {
        throw new Error("--limit must be a positive integer");
      }
      const account = optionValue(args, "--account");
      const result = await reported(
        "GitHub stars",
        () =>
          syncGitHubStars(db, {
            ...(account ? { account } : {}),
            ...(limit ? { limit } : {}),
          }),
        (synced) =>
          `${synced.imported} new · ${synced.updated} updated · ${synced.removed} removed`,
      );
      if (isInteractive && !args.includes("--json")) return;
      console.log(
        isInteractive && !args.includes("--json")
          ? renderCountsText("GitHub stars", [
              [result.imported, "new"],
              [result.updated, "updated"],
              [result.removed, "removed"],
            ])
          : JSON.stringify(result, null, 2),
      );
      return;
    }

    if (command === "sync" && args[1] === "browsers") {
      const rawLimit = optionValue(args, "--limit");
      const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
      if (rawLimit && (!Number.isFinite(limit) || (limit ?? 0) < 1)) {
        throw new Error("--limit must be a positive integer");
      }
      const provider = optionValue(args, "--browser");
      const profile = optionValue(args, "--profile");
      const result = await reported(
        "Browser bookmarks",
        async () =>
          syncBrowserBookmarks(db, {
            ...(provider ? { provider } : {}),
            ...(profile ? { profile } : {}),
            ...(limit ? { limit } : {}),
          }),
        (synced) =>
          `${synced.imported + synced.updated} read · ${synced.imported} new · ${synced.updated} updated`,
      );
      if (!isInteractive || args.includes("--json")) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      if (isInteractive && !args.includes("--json")) {
        // The live line already carried the counts; only the failures are left,
        // and they are the reason someone ran this.
        const broken = result.sources.filter((source) => source.error);
        if (broken.length === 0) return;
        console.log(
          broken
            .map((source) => `  ${bad("!")} ${bold(source.provider)}  ${clip(source.error ?? "", 70)}`)
            .join("\n"),
        );
        return;
      }
      const failed = result.sources.filter((source) => source.error);
      const out = [
        renderCountsText("Browser bookmarks", [
          [result.imported, "new"],
          [result.updated, "updated"],
          [result.removed, "removed"],
          [result.skipped, "skipped"],
        ]),
      ];
      for (const source of failed) {
        out.push("", `  ${bad("!")} ${bold(source.provider)}  ${clip(source.error ?? "", 70)}`);
      }
      console.log(out.join("\n"));
      return;
    }

    if (command === "browsers") {
      const configured = readConfig().browsers;
      // With nothing recorded, "all" means every browser that is installed. A
      // leftover profile of an uninstalled browser stays off until asked for.
      const isEnabled = (provider: string): boolean =>
        configured === null ? isBrowserInstalled(provider) : configured.includes(provider);
      const known = [...BROWSER_PROVIDERS].sort((a, b) => a.localeCompare(b));

      // --enable is the only writer of the browser selection, so the palette
      // shells out to it rather than reimplementing the config file format.
      const request = optionValue(args, "--enable");
      if (request !== undefined) {
        const requested = request.trim().toLowerCase();
        let next: string[] | null;
        if (requested === "all" || requested === "") next = null;
        else if (requested === "none") next = [];
        else next = [...new Set(requested.split(",").map((name) => name.trim()).filter(Boolean))];
        const unknown = (next ?? []).filter((name) => !BROWSER_PROVIDERS.has(name));
        if (unknown.length > 0) {
          throw new Error(
            `unknown browser${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. ` +
              `Known browsers: ${known.join(", ")}`,
          );
        }
        // Rules the reader wrote about what to ignore are not this command's
        // to erase, so the rest of the config is carried over.
        writeConfig({ ...readConfig(), browsers: next });
        console.log(JSON.stringify({ config: atlasConfigPath(), browsers: next ?? "all" }, null, 2));
        return;
      }

      // The diagnostic for "why is Safari empty?": it reports the permission
      // error per source instead of failing the whole run.
      // Every source is read once here, and the pages it holds are kept, so the
      // per-browser totals come from the browser files rather than from what
      // happens to be synced. A browser that is switched off has its saves marked
      // removed, so a database view reports nothing for exactly the browsers
      // someone opens this list to decide about.
      const pagesByProvider = new Map<string, Set<string>>();
      const sources = discoverBrowserSources().map((source) => {
        const base = {
          provider: source.provider,
          profile: source.profile,
          kind: source.kind,
          path: source.path,
          installed: isBrowserInstalled(source.provider),
          enabled: isEnabled(source.provider),
        };
        try {
          const bookmarks = readBrowserSource(source);
          const pages = pagesByProvider.get(source.provider) ?? new Set<string>();
          for (const page of distinctBookmarkPages(bookmarks)) pages.add(page);
          pagesByProvider.set(source.provider, pages);
          return { ...base, bookmarks: bookmarks.length };
        } catch (error) {
          return { ...base, error: error instanceof Error ? error.message : String(error) };
        }
      });
      const report = {
        config: atlasConfigPath(),
        // `configured` is null for "every installed browser", which reads as "all".
        enabled: (configured ?? "all") as "all" | string[],
        known,
        found: sources.length,
        // Per browser, not per profile: pages is what it holds and unique is what
        // nothing else holds, so a browser with a thousand bookmarks and four
        // unique pages reads as what it is.
        contributions: browserContributions(pagesByProvider),
        sources,
      };
      console.log(
        isInteractive && !args.includes("--json")
          ? renderBrowsersText(report)
          : JSON.stringify(report, null, 2),
      );
      return;
    }

    if (command === "search") {
      const query = positional(args.slice(1)).join(" ").trim();
      if (!query) throw new Error("search requires a query");
      const limit = Number.parseInt(optionValue(args, "--limit") ?? "10", 10);
      const hits = searchResources(db, query, limit);
      // Piped output stays JSON: the palette parses it, and so does anything else
      // that shells out. Prose is for the person watching.
      console.log(
        isInteractive && !args.includes("--json")
          ? renderSearchText(query, hits)
          : JSON.stringify(hits, null, 2),
      );
      return;
    }

    if (command === "recall") {
      const focus = positional(args.slice(1)).join(" ").trim();
      const useStage = args.includes("--stage");
      if (!focus && !useStage) throw new Error("recall requires a task description");
      const explicitRepo = optionValue(args, "--repo");
      const repoPath = explicitRepo ?? (useStage ? process.cwd() : undefined);
      // --stage derives "where the project is now" from git so the caller does
      // not have to describe the current state by hand.
      const stage = useStage && repoPath ? collectStage(repoPath, focus) : null;
      if (!focus && !stage) throw new Error("recall found nothing to work with; pass a task description");
      const limit = Number.parseInt(optionValue(args, "--limit") ?? "5", 10);
      if (stage) process.stderr.write(`stage: branch=${stage.branch ?? "?"} · ${stage.commits.length} commits · ${stage.files.length} files\n`);
      const hits = recall(db, {
        task: focus,
        ...(repoPath ? { repoPath } : {}),
        ...(stage ? { stage: stage.description } : {}),
        limit,
      });
      console.log(
        isInteractive && !args.includes("--json")
          ? renderRecallText(focus || stage?.description || "", hits)
          : JSON.stringify(hits, null, 2),
      );
      return;
    }

    if (command === "related") {
      const id = Number.parseInt(args[1] ?? "", 10);
      if (!Number.isFinite(id) || id < 1) throw new Error("related requires a numeric resource id");
      const limit = Number.parseInt(optionValue(args, "--limit") ?? "10", 10);
      console.log(JSON.stringify(relatedResources(db, id, { limit }), null, 2));
      return;
    }

    if (command === "import" && args[1] === "x-json") {
      const file = args[2];
      if (!file || file.startsWith("--")) throw new Error("import x-json requires a file path");
      const account = optionValue(args, "--account");
      console.log(
        JSON.stringify(
          importXJsonFile(db, file, {
            ...(account ? { account } : {}),
            reconcile: args.includes("--reconcile"),
          }),
          null,
          2,
        ),
      );
      return;
    }

    if (command === "enrich" && args[1] === "x-posts") {
      console.log(JSON.stringify(repairXPosts(db), null, 2));
      return;
    }

    if (command === "enrich" && args[1] === "web-pages") {
      const limit = Number.parseInt(optionValue(args, "--limit") ?? "25", 10);
      const concurrency = Number.parseInt(optionValue(args, "--concurrency") ?? "4", 10);
      if (!Number.isFinite(limit) || limit < 1) throw new Error("--limit must be a positive integer");
      if (!Number.isFinite(concurrency) || concurrency < 1) {
        throw new Error("--concurrency must be a positive integer");
      }
      const cookies = optionValue(args, "--cookies");
      if (cookies !== undefined && !cookies.trim()) throw new Error("--cookies needs a browser name");
      if (cookies) {
        console.log(
          `  ${dim(`borrowing ${cookies}'s cookies — pages that want a signed-in visitor get one`)}`,
        );
      }
      const pages = await reported(
        "Page text",
        () =>
          enrichWebPages(db, {
            limit,
            concurrency,
            refresh: args.includes("--refresh"),
            failedOnly: args.includes("--failed"),
            render: args.includes("--render"),
            ...(cookies ? { cookiesFrom: cookies } : {}),
          }),
        (result) =>
          `${result.enriched} read · ${result.unchanged} unchanged · ${result.empty} nothing to read · ${result.failed} failed`,
      );
      // A failed page is worth one line, not silence: it is the only way the
      // reader learns that something in their collection cannot be searched.
      if (pages.failed > 0 && !args.includes("--json")) {
        console.log(`  ${dim(`${plural(pages.failed, "page")} could not be read — see  atlas unreadable`)}`);
      }
      if (isInteractive && !args.includes("--json")) return;
      console.log(
        isInteractive && !args.includes("--json")
          ? renderCountsText("Page text", [
              [pages.enriched, "read"],
              [pages.unchanged, "unchanged"],
              [pages.empty, "nothing to read"],
              [pages.failed, "failed"],
            ])
          : JSON.stringify(pages, null, 2),
      );
      return;
    }

    if (command === "enrich" && args[1] === "github-readmes") {
      const limit = Number.parseInt(optionValue(args, "--limit") ?? "25", 10);
      const concurrency = Number.parseInt(optionValue(args, "--concurrency") ?? "4", 10);
      if (!Number.isFinite(limit) || limit < 1) throw new Error("--limit must be a positive integer");
      if (!Number.isFinite(concurrency) || concurrency < 1) {
        throw new Error("--concurrency must be a positive integer");
      }
      const readmes = await reported(
        "READMEs",
        () => enrichGitHubReadmes(db, { limit, concurrency, refresh: args.includes("--refresh") }),
        (result) =>
          `${result.enriched} read · ${result.unchanged} unchanged · ${result.missing} missing · ${result.failed} failed`,
      );
      if (isInteractive && !args.includes("--json")) return;
      console.log(
        isInteractive && !args.includes("--json")
          ? renderCountsText("READMEs", [
              [readmes.enriched, "read"],
              [readmes.unchanged, "unchanged"],
              [readmes.missing, "missing"],
              [readmes.failed, "failed"],
            ])
          : JSON.stringify(readmes, null, 2),
      );
      return;
    }

    if (command === "get") {
      const id = Number.parseInt(args[1] ?? "", 10);
      if (!Number.isFinite(id) || id < 1) throw new Error("get requires a numeric resource id");
      const resource = getResource(db, id, args.includes("--content"));
      if (!resource) throw new Error(`resource ${id} not found`);
      console.log(
        isInteractive && !args.includes("--json")
          ? renderResourceText(resource, args.includes("--content"))
          : JSON.stringify(resource, null, 2),
      );
      return;
    }

    if (command === "note") {
      const id = Number.parseInt(args[1] ?? "", 10);
      if (!Number.isFinite(id) || id < 1) throw new Error("note requires a numeric resource id");
      const text = positional(args.slice(2)).join(" ").trim();
      if (!text || args.includes("--clear")) {
        db.prepare("DELETE FROM resource_notes WHERE resource_id = ?").run(id);
      } else {
        db.prepare(`
          INSERT INTO resource_notes (resource_id, context, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(resource_id) DO UPDATE SET
            context = excluded.context, updated_at = excluded.updated_at
        `).run(id, text, new Date().toISOString());
      }
      refreshResourceFts(db, id);
      const row = db.prepare("SELECT context FROM resource_notes WHERE resource_id = ?").get(id) as
        | { context: string }
        | undefined;
      console.log(JSON.stringify({ id, context: row?.context ?? null }, null, 2));
      return;
    }

    if (command === "extension" && args[1] === "install") {
      const installed = installExtensionHost();
      if (isInteractive && !args.includes("--json")) {
        const lines = [
          `  ${good("✓")} ${bold("Browser add-on is set up")}`,
          "",
          dim(`  host    ${installed.script}`),
          installed.manifests.length > 0
            ? dim(`  for     ${installed.manifests.map((path) => path.split("/").slice(-3)[0]).join(", ")}`)
            : bad("  for     no installed browser was found"),
          "",
          `  ${bold("Two steps, once:")} restart the browser — it reads these manifests`,
          dim("  only at startup, and a stale one looks exactly like a broken host."),
          "",
          `  Then open  ${accent("brave://extensions")} , switch on ${bold("Developer mode")},`,
          `  press ${bold("Load unpacked")} and choose:`,
          "",
          `    ${installed.extensionPath}`,
          "",
          dim("  From then on the extension hands your bookmarks over, and the tool"),
          dim("  does not need Full Disk Access for them at all."),
        ];
        console.log(lines.join("\n"));
      } else {
        console.log(JSON.stringify(installed, null, 2));
      }
      return;
    }

    if (command === "prune" && args.includes("--browsers")) {
      // Reporting only: the browser's file is left untouched. See
      // src/browserprune.ts for the measurement that decided it.
      const result = await pruneBrowsers(db);
      console.log(
        isInteractive && !args.includes("--json")
          ? renderBrowserPruneText(result)
          : JSON.stringify(result, null, 2),
      );
      return;
    }

    if (command === "prune") {
      const dryRun = args.includes("--dry-run");
      const pruned = pruneOrphanResources(db, { dryRun });
      console.log(
        isInteractive && !args.includes("--json")
          ? renderPruneText(pruned, dryRun)
          : JSON.stringify(pruned, null, 2),
      );
      return;
    }

    if (command === "sync" && args[1] === "all") {
      // The same pass `setup` makes, for the scheduler to call without needing to
      // know which four commands a full update is made of.
      const text = await reportSetup(db, "Sync", {});
      if (text) console.log(text);
      return;
    }

    if (command === "schedule") {
      const action = args[1] ?? "status";
      if (action === "on") {
        const plist = enableSchedule({ node: stableNodePath(), cli: process.argv[1] ?? "atlas" });
        console.log(
          [
            `  ${good("✓")} ${bold("Background sync is on")} — every hour, in the background.`,
            "",
            dim(`  job    ${plist}`),
            dim(`  log    ${scheduleLogPath()}`),
            dim("  turn it off with  atlas schedule off"),
          ].join("\n"),
        );
        return;
      }
      if (action === "off") {
        const existed = disableSchedule();
        console.log(
          existed
            ? `  ${good("✓")} Background sync is off. Nothing else changed.`
            : `  Background sync was already off.`,
        );
        return;
      }
      if (action !== "status") throw new Error("schedule takes on, off, or status");
      const state = scheduleState();
      const out = [heading("Schedule"), rule(), ""];
      out.push(
        state.enabled
          ? `  ${good("✓")} ${bold("on")} — every hour, in the background`
          : `  ${dim("off")} — nothing runs unless you ask`,
      );
      out.push("");
      out.push(...fields([["job", schedulePlistPath()], ["log", state.logPath]], 2));
      if (!state.enabled) {
        out.push("");
        out.push(dim("  turn it on with  atlas schedule on"));
      }
      console.log(out.join("\n"));
      return;
    }

    if (command === "setup") {
      const rawLimit = optionValue(args, "--limit");
      const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
      if (rawLimit && (!Number.isFinite(limit) || (limit ?? 0) < 1)) {
        throw new Error("--limit must be a positive integer");
      }
      const text = await reportSetup(db, "Setup", limit ? { limit } : {});
      if (text) console.log(text);
      return;
    }

    if (command === "unreadable") {
      const rows = listUnreadable(db);
      const remove = optionValue(args, "--remove");
      if (remove === undefined) {
        console.log(
          isInteractive && !args.includes("--json") ? renderUnreadableText(rows) : JSON.stringify(rows, null, 2),
        );
        return;
      }
      const wanted = remove.trim().toLowerCase();
      const known = Object.keys(UNREADABLE_LABELS) as UnreadableGroup[];
      const groups =
        wanted === "all" ? known : wanted.split(",").map((name) => name.trim()).filter(Boolean);
      const unknown = groups.filter((name) => !known.includes(name as UnreadableGroup));
      if (unknown.length > 0) {
        throw new Error(`unreadable --remove takes ${known.join(", ")}, or all; not "${unknown.join(", ")}"`);
      }
      const chosen = rows.filter((row) => groups.includes(row.group));
      const hidden = hideUnreadable(db, chosen.map((row) => row.id));
      console.log(
        hidden === 0
          ? `  Nothing to take out${groups.length > 0 ? ` in ${groups.join(", ")}` : ""}.`
          : [
              `  ${good("✓")} Took ${plural(chosen.length, "page")} out of the collection.`,
              "",
              dim("  They are hidden from search, recall and the palette, and nothing has been deleted."),
              dim("  Run  atlas prune --dry-run  to see what deleting them for real would remove."),
            ].join("\n"),
      );
      return;
    }

    if (command === "status") {
      const counts = db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM resources) AS resources,
          (SELECT COUNT(*) FROM saves WHERE unsaved_at IS NULL) AS activeSaves,
          (SELECT COUNT(*) FROM resources_fts) AS indexedResources,
          (SELECT COUNT(*) FROM captures WHERE kind = 'github_readme') AS readmeCaptures,
          (SELECT COUNT(*) FROM x_posts) AS xPosts,
          (SELECT COUNT(*) FROM chunks) AS chunks,
          (SELECT COUNT(*) FROM resources r
             JOIN saves s ON s.resource_id = r.id AND s.unsaved_at IS NULL
             LEFT JOIN resource_fetch_state f
               ON f.resource_id = r.id AND f.kind = 'web_page'
            WHERE r.resource_type = 'web_page' AND f.resource_id IS NULL) AS webPagesPending
      `).get() as {
        resources: number;
        activeSaves: number;
        indexedResources: number;
        readmeCaptures: number;
        xPosts: number;
        chunks: number;
        webPagesPending: number;
      };
      // Only pages still on a shelf: a bookmark that was hidden or unstarred is
      // not a failure anyone can act on, and reporting it makes the number look
      // like it is growing on its own.
      const fetchState = db.prepare(`
        SELECT f.kind, f.status, COUNT(*) AS count
        FROM resource_fetch_state f
        JOIN saves s ON s.resource_id = f.resource_id AND s.unsaved_at IS NULL
        GROUP BY f.kind, f.status
        ORDER BY f.kind, f.status
      `).all() as Array<{ kind: string; status: string; count: number }>;
      const sync = db.prepare(`
        SELECT i.provider, i.account, c.high_watermark AS highWatermark,
               c.last_success_at AS lastSuccessAt, c.last_reconciled_at AS lastReconciledAt,
               c.last_error AS lastError,
               (SELECT MAX(s.updated_at) FROM saves s WHERE s.integration_id = i.id) AS lastSavedAt
        FROM integrations i
        LEFT JOIN sync_checkpoints c ON c.integration_id = i.id
        ORDER BY i.provider, i.account
      `).all() as Array<{
        provider: string;
        account: string;
        highWatermark: string | null;
        lastSuccessAt: string | null;
        lastReconciledAt: string | null;
        lastError: string | null;
        lastSavedAt: string | null;
      }>;
      const byType = db.prepare(`
        SELECT r.resource_type AS type, COUNT(*) AS count
        FROM resources r
        JOIN saves s ON s.resource_id = r.id AND s.unsaved_at IS NULL
        GROUP BY r.resource_type
        ORDER BY count DESC
      `).all() as Array<{ type: string; count: number }>;

      if (args.includes("--json")) {
        console.log(
          JSON.stringify(
            { database: databasePath(), counts, byType, fetchState, sync },
            null,
            2,
          ),
        );
        return;
      }
      console.log(renderStatusText({ database: databasePath(), counts, byType, fetchState, sync }));
      return;
    }

    throw new Error(`Unknown command: ${args.join(" ")}`);
  } finally {
    db.close();
  }
}

main().catch((error) => {
  // Known failures are explained in plain words; anything unrecognised is
  // printed exactly as it arrived, because a guess is worse than the truth.
  console.error(explainFailure(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
