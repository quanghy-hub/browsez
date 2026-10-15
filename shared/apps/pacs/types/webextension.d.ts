/**
 * Ambient declarations for WebExtension APIs (Firefox / Chrome MV3).
 */

declare namespace chrome {
  namespace runtime {
    interface MessageSender {
      id?: string;
      url?: string;
      origin?: string;
      tab?: chrome.tabs.Tab;
      frameId?: number;
      documentId?: number;
    }

    interface MessageResponse {
      ok?: boolean;
      error?: string;
      result?: unknown;
      [key: string]: unknown;
    }

    interface LastError {
      message: string;
    }

    var lastError: LastError | undefined;

    function sendMessage(message: unknown, callback?: (response: any) => void): Promise<any>;
    function sendNativeMessage(application: string, message: unknown, callback?: (response: any) => void): Promise<any>;
    function getURL(path: string): string;

    const onMessage: {
      addListener(
        listener: (message: any, sender: MessageSender, sendResponse: (response?: any) => void) => boolean | void | Promise<any>
      ): void;
      removeListener(listener: Function): void;
      hasListener(listener: Function): boolean;
    };

    const onInstalled: {
      addListener(listener: (details: { reason: string; previousVersion?: string }) => void): void;
    };

    const onStartup: {
      addListener(listener: () => void): void;
    };
  }

  namespace storage {
    interface StorageChange {
      oldValue?: any;
      newValue?: any;
    }

    interface StorageArea {
      get(keys?: string | string[] | Record<string, any> | null): Promise<Record<string, any>>;
      get(keys: string | string[] | Record<string, any> | null, callback: (items: Record<string, any>) => void): void;
      set(items: Record<string, any>): Promise<void>;
      set(items: Record<string, any>, callback?: () => void): void;
      remove(keys: string | string[]): Promise<void>;
      remove(keys: string | string[], callback?: () => void): void;
      clear(): Promise<void>;
      clear(callback?: () => void): void;
    }

    var local: StorageArea;
    var session: StorageArea;
    var sync: StorageArea;

    const onChanged: {
      addListener(listener: (changes: Record<string, StorageChange>, areaName: string) => void): void;
    };
  }

  namespace tabs {
    interface Tab {
      id?: number;
      index: number;
      windowId: number;
      active: boolean;
      url?: string;
      title?: string;
      favIconUrl?: string;
      pendingUrl?: string;
      status?: string;
      pinned?: boolean;
      openerTabId?: number;
      mutedInfo?: { muted: boolean };
    }

    interface CreateProperties {
      url?: string;
      active?: boolean;
      index?: number;
      openerTabId?: number;
      pinned?: boolean;
      windowId?: number;
    }

    interface QueryInfo {
      active?: boolean;
      currentWindow?: boolean;
      lastFocusedWindow?: boolean;
      windowId?: number;
      windowType?: string;
      status?: string;
      url?: string | string[];
      title?: string;
      pinned?: boolean;
    }

    function create(createProperties: CreateProperties): Promise<Tab>;
    function remove(tabIds: number | number[]): Promise<void>;
    function query(queryInfo: QueryInfo): Promise<Tab[]>;
    function get(tabId: number): Promise<Tab>;
    function update(tabId: number, updateProperties: Record<string, any>): Promise<Tab>;
    function captureVisibleTab(windowId?: number, options?: { format?: string; quality?: number }): Promise<string>;
    function reload(tabId?: number, reloadProperties?: { bypassCache?: boolean }): Promise<void>;
  }

  namespace cookies {
    interface Cookie {
      name: string;
      value: string;
      domain: string;
      hostOnly: boolean;
      path: string;
      secure: boolean;
      httpOnly: boolean;
      sameSite: string;
      session: boolean;
      expirationDate?: number;
      storeId: string;
      partitionKey?: any;
    }

    interface CookieStore {
      id: string;
      tabIds: number[];
    }

    function get(details: { url: string; name: string; storeId?: string }): Promise<Cookie | null>;
    function getAll(details?: { domain?: string; url?: string; storeId?: string; name?: string }): Promise<Cookie[]>;
    function set(details: Record<string, any>): Promise<Cookie | null>;
    function remove(details: { url: string; name: string; storeId?: string; partitionKey?: any }): Promise<any>;
    function getAllCookieStores(): Promise<CookieStore[]>;
  }

  namespace permissions {
    function contains(permissions: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
    function request(permissions: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
    function remove(permissions: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
  }

  namespace offscreen {
    enum Reason {
      AUDIO_PLAYBACK = "AUDIO_PLAYBACK",
      CLIPBOARD = "CLIPBOARD"
    }
    function createDocument(parameters: { url: string; reasons: string[]; justification: string }): Promise<void>;
    function closeDocument(): Promise<void>;
    function hasDocument(): Promise<boolean>;
  }

  namespace scripting {
    function executeScript(details: {
      target: { tabId: number; allFrames?: boolean; frameIds?: number[] };
      files?: string[];
      func?: (...args: any[]) => any;
      args?: any[];
    }): Promise<any[]>;
  }
}

declare namespace browser {
  export import runtime = chrome.runtime;
  export import storage = chrome.storage;
  export import tabs = chrome.tabs;
  export import cookies = chrome.cookies;
  export import permissions = chrome.permissions;
  export import scripting = chrome.scripting;
}
