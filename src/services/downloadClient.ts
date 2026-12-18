import { invoke } from "@tauri-apps/api/core";
import type {
  AppRuntimeInfo,
  AppSettings,
  DownloadEngineConfig,
  FileCategory,
  MediaIndexResult,
  IconPackListResponse,
  IconPackManifest,
  MediaToolsStatus,
  PluginIndexResult,
  PluginListResponse,
  PluginManifest,
  PostUpdateNotice,
  UpdateCheckResult,
  UrlProbeResult,
} from "../types";

import { DEFAULT_CATEGORIES } from "../config/appConfig";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function inferCategoryFromName(name: string): FileCategory {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (!ext) return "other";
  const matched = DEFAULT_CATEGORIES.find((c) => c.extensions.includes(ext));
  return matched ? matched.id : "other";
}

export const downloadClient = {
  async probeUrl(url: string): Promise<UrlProbeResult> {
    if (!isTauriRuntime()) {
      const clean = url.split("?")[0] ?? url;
      const fileName = clean.split("/").pop() || "download.bin";
      return {
        url,
        fileName,
        totalBytes: 128 * 1024 * 1024,
        supportsRanges: true,
        mimeType: "application/octet-stream",
        category: inferCategoryFromName(fileName),
      };
    }
    return invoke<UrlProbeResult>("probe_url", { url });
  },

  async startDownload(params: {
    taskId: string;
    url: string;
    fileName: string;
    downloadDir: string;
    threads: number;
    organizeByCategory: boolean;
    skipExistingFiles: boolean;
    autoVerifyChecksum?: boolean;
    autoExtractArchives?: boolean;
  }): Promise<string> {
    if (!isTauriRuntime()) {
      return `${params.downloadDir}/${params.fileName}`;
    }
    return invoke<string>("start_download", { req: params });
  },

  async pauseDownload(taskId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("pause_download", { taskId });
  },

  async openFolderPath(path: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("open_folder_path", { path });
  },

  async openFilePath(path: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("open_file_path", { path });
  },

  async openWithDialog(path: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("open_with_dialog", { path });
  },

  async renameDownloadedFile(
    oldPath: string,
    newName: string,
  ): Promise<string> {
    if (!isTauriRuntime()) return newName;
    return invoke<string>("rename_downloaded_file", { oldPath, newName });
  },

  async moveDownloadedFile(
    oldPath: string,
    targetDir: string,
  ): Promise<string> {
    if (!isTauriRuntime()) return `${targetDir}/${oldPath.split(/[\\/]/).pop() ?? "file"}`;
    return invoke<string>("move_downloaded_file", { oldPath, targetDir });
  },

  async inspectSavedFiles(paths: string[]): Promise<Record<string, number>> {
    if (!isTauriRuntime() || paths.length === 0) return {};
    return invoke<Record<string, number>>("inspect_saved_files", { paths });
  },

  async prepareSaveFolder(
    path: string,
    fallbackDir: string,
  ): Promise<{
    resolvedDir: string;
    existed: boolean;
    created: boolean;
    usedFallback: boolean;
    originalMissing?: string | null;
  }> {
    if (!isTauriRuntime()) {
      return {
        resolvedDir: path || fallbackDir,
        existed: true,
        created: false,
        usedFallback: false,
        originalMissing: null,
      };
    }
    return invoke("prepare_save_folder", { path, fallbackDir });
  },

  async deleteDownloadedFiles(paths: string[]): Promise<number> {
    if (!isTauriRuntime() || paths.length === 0) return 0;
    return invoke<number>("delete_downloaded_files", { paths });
  },

  async openExternalUrl(url: string): Promise<void> {
    if (!isTauriRuntime()) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    return invoke<void>("open_external_url", { url });
  },

  async browseFolder(title: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string | null>("browse_folder", { title });
  },

  async getDefaultPaths(): Promise<{ downloadDir: string }> {
    if (!isTauriRuntime()) {
      return { downloadDir: "~/Downloads/ThreadLink" };
    }
    return invoke<{ downloadDir: string }>("get_default_paths");
  },

  async getSettings(): Promise<AppSettings | null> {
    if (!isTauriRuntime()) return null;
    return invoke<AppSettings>("get_settings");
  },

  async saveSettings(newSettings: AppSettings): Promise<AppSettings> {
    if (!isTauriRuntime()) return newSettings;
    return invoke<AppSettings>("save_settings", { newSettings });
  },

  async getEngineConfig(): Promise<DownloadEngineConfig | null> {
    if (!isTauriRuntime()) return null;
    return invoke<DownloadEngineConfig | null>("get_engine_config");
  },

  async saveEngineConfig(config: DownloadEngineConfig): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("save_engine_config_cmd", { config });
  },

  async openOptionsWindow(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("open_options_window");
  },

  async openSubwindow(params: {
    label: string;
    title: string;
    width: number;
    height: number;
    minWidth?: number;
    minHeight?: number;
    resizable?: boolean;
  }): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("open_subwindow", {
      label: params.label,
      title: params.title,
      width: params.width,
      height: params.height,
      minWidth: params.minWidth ?? 420,
      minHeight: params.minHeight ?? 240,
      resizable: params.resizable ?? true,
    });
  },

  async closeSubwindow(label: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("close_subwindow", { label });
  },

  async minimizeToManager(fromLabel?: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("minimize_to_manager", { fromLabel });
  },

  async revealWindow(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("reveal_current_window");
  },

  async checkMediaTools(): Promise<MediaToolsStatus> {
    if (!isTauriRuntime()) {
      return {
        ytdlpAvailable: false,
        ytdlpPath: "",
        ffmpegAvailable: false,
        ffmpegPath: "",
      };
    }
    return invoke<MediaToolsStatus>("check_media_tools");
  },

  async installYtdlp(): Promise<string> {
    if (!isTauriRuntime()) return "";
    return invoke<string>("install_ytdlp");
  },

  async indexMediaUrl(
    url: string,
    singleOnly = false,
  ): Promise<MediaIndexResult> {
    if (!isTauriRuntime()) {
      throw new Error("Media indexing requires the desktop runtime");
    }
    return invoke<MediaIndexResult>("index_media_url", { url, singleOnly });
  },

  async getFileTypeIcons(extensions: string[]): Promise<Record<string, string>> {
    if (!isTauriRuntime() || extensions.length === 0) return {};
    return invoke<Record<string, string>>("get_file_type_icons", { extensions });
  },

  async getBridgeBrowsers(): Promise<{
    chromeEnabled: boolean;
    firefoxEnabled: boolean;
  }> {
    if (!isTauriRuntime()) {
      return { chromeEnabled: true, firefoxEnabled: true };
    }
    return invoke<{ chromeEnabled: boolean; firefoxEnabled: boolean }>(
      "get_bridge_browsers",
    );
  },

  async setBridgeBrowsers(
    chromeEnabled: boolean,
    firefoxEnabled: boolean,
  ): Promise<{ chromeEnabled: boolean; firefoxEnabled: boolean }> {
    if (!isTauriRuntime()) {
      return { chromeEnabled, firefoxEnabled };
    }
    return invoke<{ chromeEnabled: boolean; firefoxEnabled: boolean }>(
      "set_bridge_browsers",
      { chromeEnabled, firefoxEnabled },
    );
  },

  async getExtensionPaths(): Promise<{
    chromeDir: string;
    firefoxDir: string;
  }> {
    if (!isTauriRuntime()) {
      return {
        chromeDir: "extension/chrome-extension",
        firefoxDir: "extension/firefox-extension",
      };
    }
    return invoke<{ chromeDir: string; firefoxDir: string }>(
      "get_extension_paths",
    );
  },

  async readClipboardText(): Promise<string> {
    if (isTauriRuntime()) {
      try {
        return await invoke<string>("read_clipboard_text");
      } catch {
        return "";
      }
    }
    try {
      return await navigator.clipboard.readText();
    } catch {
      return "";
    }
  },

  async writeClipboardText(text: string): Promise<void> {
    if (isTauriRuntime()) {
      try {
        await invoke<void>("write_clipboard_text", { text });
        return;
      } catch {
        return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Ignore in browser preview
    }
  },

  async listPlugins(): Promise<PluginListResponse> {
    if (!isTauriRuntime()) {
      return { pluginsDir: "AppData/ThreadLink/plugins", plugins: [] };
    }
    return invoke<PluginListResponse>("list_plugins");
  },

  async installPluginFromJson(rawJson: string): Promise<PluginManifest> {
    return invoke<PluginManifest>("install_plugin_from_json", { rawJson });
  },

  async browseAndInstallPlugin(): Promise<PluginManifest | null> {
    if (!isTauriRuntime()) return null;
    return invoke<PluginManifest | null>("browse_and_install_plugin");
  },

  async indexPluginsFromSource(source: string): Promise<PluginIndexResult> {
    if (!isTauriRuntime()) {
      throw new Error("Plugin indexing requires the desktop runtime");
    }
    return invoke<PluginIndexResult>("index_plugins_from_source", { source });
  },

  async installIndexedPlugins(
    plugins: PluginManifest[],
  ): Promise<PluginManifest[]> {
    if (!isTauriRuntime()) return plugins;
    return invoke<PluginManifest[]>("install_indexed_plugins", { plugins });
  },

  async togglePlugin(id: string, enabled: boolean): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("toggle_plugin", { id, enabled });
  },

  async removePlugin(id: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("remove_plugin", { id });
  },

  async listIconPacks(): Promise<IconPackListResponse> {
    if (!isTauriRuntime()) {
      return { packsDir: "AppData/ThreadLink/icon-packs", packs: [] };
    }
    return invoke<IconPackListResponse>("list_icon_packs");
  },

  async importIconPack(): Promise<IconPackManifest | null> {
    if (!isTauriRuntime()) return null;
    return invoke<IconPackManifest | null>("import_icon_pack");
  },

  async removeIconPack(id: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("remove_icon_pack", { id });
  },

  async prewarmMediaUrls(urls: string[]): Promise<void> {
    if (!isTauriRuntime() || urls.length === 0) return;
    try {
      await invoke<void>("prewarm_media_urls", { urls });
    } catch {
      // Best-effort background lookahead
    }
  },

  async startMediaDownload(params: {
    taskId: string;
    url: string;
    title: string;
    quality: string;
    downloadDir: string;
    organizeByCategory: boolean;
    threads?: number;
    referrer?: string;
    skipExistingFiles?: boolean;
  }): Promise<string> {
    if (!isTauriRuntime()) return `${params.downloadDir}/${params.title}.mp4`;
    return invoke<string>("start_media_download", { req: params });
  },

  async stopMediaDownload(taskId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("stop_media_download", { taskId });
  },

  async cleanupTaskTemp(
    taskId: string,
    partialPath?: string | null,
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("cleanup_task_temp", {
      taskId,
      partialPath: partialPath ?? null,
    });
  },

  async showEntryContextMenu(payload: {
    canOpenSingleFile: boolean;
    hasFolder: boolean;
    singleSelected: boolean;
    selectedCount: number;
    canResumeAny: boolean;
    canPauseAny: boolean;
    canEnqueueAny: boolean;
    canDequeueAny: boolean;
    doubleClickAction: string;
    categories: { id: string; label: string }[];
  }): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("show_entry_context_menu", { payload });
  },

  async getRuntimeInfo(): Promise<AppRuntimeInfo> {
    if (!isTauriRuntime()) {
      return {
        version: "0.1.0-beta.5",
        releaseChannel: "Public Beta",
        isPortable: false,
        isStore: false,
        edition: "Web Preview",
        exeDir: ".",
        dataDir: "AppData/ThreadLink",
        osLabel: "Browser",
        isLegacyWindows: false,
        repoUrl: "https://github.com/TeaAndCuriosity/ThreadLink",
        storeUrl: "https://apps.microsoft.com/detail/9PFF8G3PQ4C0",
      };
    }
    return invoke<AppRuntimeInfo>("get_runtime_info");
  },

  async checkForUpdates(includeBeta: boolean): Promise<UpdateCheckResult> {
    if (!isTauriRuntime()) {
      return {
        currentVersion: "0.1.0-beta.5",
        updateAvailable: false,
        latestVersion: "0.1.0-beta.5",
        releaseName: "Thread Link 0.1.0-beta.5",
        tagName: "v0.1.0-beta.5",
        isPrerelease: true,
        publishedAt: "",
        releaseNotes: "Desktop runtime required for GitHub Releases updates.",
        htmlUrl: "https://github.com/TeaAndCuriosity/ThreadLink/releases",
        assetName: null,
        assetSize: 0,
        downloadUrl: null,
        edition: "Portable",
        isStore: false,
        storeUrl: "ms-windows-store://pdp/?productid=9PFF8G3PQ4C0",
        requiresReinstall: false,
        extensionUpdated: false,
      };
    }
    return invoke<UpdateCheckResult>("check_for_updates", { includeBeta });
  },

  async consumePostUpdateNotice(): Promise<PostUpdateNotice | null> {
    if (!isTauriRuntime()) return null;
    try {
      return await invoke<PostUpdateNotice | null>("consume_post_update_notice");
    } catch {
      return null;
    }
  },

  async downloadAndInstallUpdate(includeBeta: boolean): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("download_and_install_update", { includeBeta });
  },

  async exitApplication(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("exit_application");
  },

  async getLogInfo(): Promise<{ logsDir: string; currentLogFile: string }> {
    if (!isTauriRuntime()) {
      return {
        logsDir: "AppData/ThreadLink/logs",
        currentLogFile: "AppData/ThreadLink/logs/threadlink.log",
      };
    }
    return invoke<{ logsDir: string; currentLogFile: string }>("get_log_info");
  },

  async openLogsFolder(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("open_logs_folder");
  },

  logEvent(
    level: "debug" | "info" | "ok" | "warn" | "error",
    scope: string,
    message: string,
    taskId?: string,
  ): void {
    if (!isTauriRuntime()) return;
    void invoke<void>("log_client_event", {
      level,
      scope,
      message,
      taskId: taskId ?? null,
    }).catch(() => {
      // Never throw from diagnostic logging
    });
  },
};
