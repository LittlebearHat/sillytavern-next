export type ExtensionType = "builtin" | "native" | "st_compat";

export interface ExtensionManifest {
  display_name?: string;
  name?: string;
  loading_order?: number;
  requires?: string[];
  optional?: string[];
  js?: string;
  css?: string;
  author?: string;
  version?: string;
  homePage?: string;
  description?: string;
  auto_update?: boolean;
  stNext?: boolean;
  [key: string]: unknown;
}

export interface ExtensionRecord {
  id: string;
  userId: string;
  name: string;
  displayName: string;
  version: string;
  author: string;
  description: string;
  sourceUrl: string;
  type: ExtensionType;
  manifest: ExtensionManifest;
  installPath: string;
  enabled: boolean;
  settings: Record<string, unknown>;
  installedAt: string | null;
  updatedAt: string | null;
}
