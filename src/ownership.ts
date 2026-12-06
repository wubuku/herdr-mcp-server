export type OwnedResourceKind = "workspace" | "tab" | "pane";

export interface OwnershipOptions {
  allowUnownedClose?: boolean;
}

export class OwnershipRegistry {
  readonly allowUnownedClose: boolean;
  private readonly workspaces = new Set<string>();
  private readonly tabs = new Set<string>();
  private readonly panes = new Set<string>();

  constructor(options: OwnershipOptions = {}) {
    this.allowUnownedClose = options.allowUnownedClose ?? false;
  }

  trackWorkspace(workspaceId: string | undefined | null): void {
    if (workspaceId && workspaceId.trim() !== "") {
      this.workspaces.add(workspaceId);
    }
  }

  trackTab(tabId: string | undefined | null): void {
    if (tabId && tabId.trim() !== "") {
      this.tabs.add(tabId);
    }
  }

  trackPane(paneId: string | undefined | null): void {
    if (paneId && paneId.trim() !== "") {
      this.panes.add(paneId);
    }
  }

  trackCreated(ids: {
    workspace_id?: string | null;
    tab_id?: string | null;
    pane_id?: string | null;
  }): void {
    this.trackWorkspace(ids.workspace_id);
    this.trackTab(ids.tab_id);
    this.trackPane(ids.pane_id);
  }

  trackFromCreateResult(result: Record<string, unknown>): void {
    const workspace = result.workspace as Record<string, unknown> | undefined;
    const tab = result.tab as Record<string, unknown> | undefined;
    const rootPane = result.root_pane as Record<string, unknown> | undefined;
    const pane = result.pane as Record<string, unknown> | undefined;

    if (workspace && typeof workspace.workspace_id === "string") {
      this.trackWorkspace(workspace.workspace_id);
    }
    if (tab && typeof tab.tab_id === "string") {
      this.trackTab(tab.tab_id);
    }
    if (rootPane && typeof rootPane.pane_id === "string") {
      this.trackPane(rootPane.pane_id);
    }
    if (pane && typeof pane.pane_id === "string") {
      this.trackPane(pane.pane_id);
    }
  }

  canClose(kind: OwnedResourceKind, id: string): boolean {
    if (this.allowUnownedClose) {
      return true;
    }
    return this.setFor(kind).has(id);
  }

  untrack(kind: OwnedResourceKind, id: string): void {
    this.setFor(kind).delete(id);
  }

  summary(): {
    allow_unowned_close: boolean;
    workspaces: string[];
    tabs: string[];
    panes: string[];
  } {
    return {
      allow_unowned_close: this.allowUnownedClose,
      workspaces: [...this.workspaces],
      tabs: [...this.tabs],
      panes: [...this.panes],
    };
  }

  private setFor(kind: OwnedResourceKind): Set<string> {
    switch (kind) {
      case "workspace":
        return this.workspaces;
      case "tab":
        return this.tabs;
      case "pane":
        return this.panes;
    }
  }
}
