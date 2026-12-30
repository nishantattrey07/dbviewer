import type { ScrollBoxRenderable } from "@opentui/core";
import {
  For,
  Index,
  Show,
  createSignal,
  createMemo,
  createEffect,
  onCleanup,
} from "solid-js";
import {
  useKeyboard,
  useTerminalDimensions,
  useRenderer,
} from "@opentui/solid";
import { observeViewport, reveal, visibleIndices } from "./viewport";
import { DataTools } from "./DataTools";
import {
  RelationshipWorkspace,
  type WorkspaceKey,
} from "./RelationshipWorkspace";
import { ExplorerContent } from "./ExplorerContent";
import type { Explorer } from "../session/explorer";
import { terminalText } from "../database/protocol";
import { theme, scrollbar } from "./theme";

export const views = ["Data", "Structure", "Relationships", "SQL"] as const;
type Focus = "views" | "tables" | "search" | "workspace" | "inspector" | "help";

const descriptions: Record<(typeof views)[number], string> = {
  Data: "Browse rows and inspect their values.",
  Structure: "Inspect columns, keys and table definitions.",
  Relationships: "Explore declared foreign keys and related records.",
  SQL: "Write queries and inspect their results.",
};

function PaneButton(p: { side: "left" | "right"; active: boolean; small: boolean; toggle: () => void }) {
  const [hot, setHot] = createSignal(false);
  const left = () => p.side === "left";
  const arrow = () => left() === p.active ? "‹" : "›";
  return (
    <box id={`toggle-${p.side}`} height={1} flexShrink={0}
      paddingLeft={p.small ? 0 : 1} paddingRight={p.small ? 0 : 1}
      backgroundColor={hot() ? theme.accent : p.active ? theme.selected : theme.panel}
      onMouseOver={() => setHot(true)} onMouseOut={() => setHot(false)} onMouseDown={p.toggle}>
      <text fg={hot() ? theme.background : p.active ? theme.identity : theme.reference}>
        {left() ? `${arrow()} Tables` : `Details ${arrow()}`}
      </text>
    </box>
  );
}

export function Shell(props: { onQuit: () => void; explorer?: Explorer }) {
  const [state, setState] = createSignal(props.explorer?.state);
  if (props.explorer) onCleanup(props.explorer.subscribe(setState));
  const field = createMemo(() => {
    const s = state(),
      name = s?.context.field;
    return name === undefined
      ? 0
      : Math.max(0, s?.page?.columns.indexOf(name) ?? 0);
  });
  const setField = (index: number) => props.explorer?.selectField(index);
  const [relations, setRelations] = createSignal(false);
  const declared = createMemo(() => {
    if (!relations()) return [];
    const s = state();
    return (
      s?.objects.flatMap((o) =>
        o.foreignKeys.filter(
          (fk) => fk.child === s.context.table || fk.parent === s.context.table,
        ),
      ) ?? []
    );
  });
  const [relationIndex, setRelationIndex] = createSignal(0);
  const openLinks = () => {
    setRelationIndex(0);
    setRelations(true);
  };
  const linkItems = createMemo(() =>
    relations()
      ? [
          ...(props.explorer?.relations() ?? []).map((action) => ({
            label: action.label,
            action,
          })),
          ...declared()
            .filter((f) => !f.resolved)
            .map((f) => ({
              label: `Unresolved · ${f.child} #${f.id} → ${f.parent}: ${f.reason ?? "Unavailable"}`,
              action: undefined,
            })),
        ]
      : [],
  );
  const chooseLink = (i: number) => {
    const r = linkItems()[i]?.action;
    if (!r) return;
    setRelations(false);
    void props.explorer?.follow(r.fk, r.target, r.forward);
  };
  const linkWindow = observeViewport();
  let linkList: ScrollBoxRenderable | undefined;
  const linkRows = createMemo(() => {
    const { y, height } = linkWindow.position();
    return visibleIndices(linkItems().length, y, height, 2);
  });
  const [gridMode, setGridMode] = createSignal<"auto" | "wide" | "field">(
    "auto",
  );
  const cycleGrid = () =>
    setGridMode(
      gridMode() === "auto" ? "wide" : gridMode() === "wide" ? "field" : "auto",
    );
  const [toolsOpen, setToolsOpen] = createSignal(false);
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal(
    "SELECT name, type FROM sqlite_schema;",
  );
  const [statement, setStatement] = createSignal(false);
  const [sqlCell, setSqlCell] = createSignal({ row: 0, col: 0 });
  const query = createMemo(() => state()?.query);
  createEffect(() => {
    query();
    setSqlCell({ row: 0, col: 0 });
  });
  const [opening, setOpening] = createSignal(false);
  const [file, setFile] = createSignal("");
  const size = useTerminalDimensions();
  const [view, setView] = createSignal(0);
  const [focus, setFocus] = createSignal<Focus>("views");
  const [search, setSearch] = createSignal("");
  const [tableCursor, setTableCursor] = createSignal("");
  const [showInternal, setShowInternal] = createSignal(false);
  const toggleInternal = () => setShowInternal(!showInternal());
  const objects = createMemo(() => state()?.objects);
  const activeName = () => (view() === 1 ? state()?.structureName : undefined) ?? state()?.context.table;
  const tables = createMemo(
    () =>
      objects()?.filter(
        (o) =>
          (showInternal() || !["shadow", "internal"].includes(o.kind)) &&
          o.name.toLowerCase().includes(search().toLowerCase()),
      ) ?? [],
  );
  const [hideTables, setHideTables] = createSignal(false);
  const [details, setDetails] = createSignal<boolean>();
  const [technical, setTechnical] = createSignal(false);
  const focusOrder = (): Focus[] =>
    state()?.path
      ? [
          "views",
          ...(sidebarShown() ? ["tables" as const, "search" as const] : []),
          "workspace",
          ...(view() === 0 && state()?.page?.rows.length
            ? ["inspector" as const]
            : []),
          "help",
        ]
      : ["views", "search", "workspace", "help"];
  const renderer = useRenderer();
  const compact = () => size().width < 100;
  const low = () => size().height < 24;
  const tableWindow = observeViewport();
  const tableHeight = () => (compact() ? 1 : 2);
  const tableRows = createMemo(() => {
    const { y, height } = tableWindow.position();
    return visibleIndices(tables().length, y, height, tableHeight());
  });
  let tableList: ScrollBoxRenderable | undefined;
  createEffect(() => {
    const items = tables();
    if (!items.some((o) => o.name === tableCursor()))
      setTableCursor(
        items.find((o) => o.name === activeName())?.name ??
          items[0]?.name ??
          "",
      );
  });
  createEffect(() => {
    const name = focus() === "tables" ? tableCursor() : activeName();
    const index = tables().findIndex((o) => o.name === name),
      h = tableHeight();
    const show = () => {
      if (!tableList || tableList.isDestroyed) return;
      tableList.scrollTop =
        index < 0
          ? 0
          : reveal(
              tableList.scrollTop,
              tableList.viewport.height,
              index * h,
              (index + 1) * h,
            );
    };
    renderer.once("frame", show);
    onCleanup(() => renderer.off("frame", show));
  });
  const focusTables = () => {
    setHideTables(false);
    setTableCursor(
      tables().find((o) => o.name === activeName())?.name ??
        tables()[0]?.name ??
        "",
    );
    setFocus("tables");
  };
  const [help, setHelp] = createSignal(false);
  const [hovered, setHovered] = createSignal<number | null>(null);
  const [status, setStatus] = createSignal(
    "Ready · shell only · no database connected",
  );
  let previousFocus: Focus = "views";
  const tooSmall = () => size().width < 64 || size().height < 18;
  const [paneWidth, setPaneWidth] = createSignal<number>();
  // Leave the workspace at least as much room as at the 64-column minimum.
  const boundPane = (width: number) =>
    Math.max(20, Math.min(Math.floor(size().width * 0.4), size().width - 44, width));
  const sidebarWidth = () => boundPane(
    paneWidth() ?? (compact() ? 20 : size().width >= 165 ? 37 : 26),
  );
  let resizeStart: number | undefined;
  let listPress: { y: number; offset: number; name: string } | undefined;
  const sidebarShown = () => !state()?.path || (view() !== 2 && !hideTables());
  const workspaceWidth = () => size().width - (sidebarShown() ? sidebarWidth() : 0);
  const detailsShown = () => focus() === "inspector" || (details() ?? workspaceWidth() >= 120);
  const toggleDetails = () => {
    const next = !detailsShown();
    setDetails(next);
    if (!next && focus() === "inspector") setFocus("workspace");
  };
  const toggleTables = () => {
    if (sidebarShown() && ["tables", "search"].includes(focus())) setFocus("workspace");
    setHideTables(!hideTables());
  };
  const openTable = async (name: string) => {
    if (!props.explorer || state()?.busy) return;
    if (view() === 1) {
      props.explorer.selectStructure(name);
      setFocus("workspace");
      return;
    }
    if (state()?.context.table !== name || !state()?.page)
      await props.explorer.table(name);
    if (state()?.context.table === name && !state()?.busy) {
      setField(0);
      setFocus("workspace");
    }
  };
  let dataViewport:
    | {
        context: NonNullable<ReturnType<typeof state>>["context"];
        viewport: { x: number; y: number };
      }
    | undefined;
  const selectView = (index: number, keepTabs = false) => {
    const explorer = props.explorer,
      s = state();
    if (index !== view()) explorer?.dismissInspection();
    if (view() === 0 && index === 2 && s && explorer) {
      dataViewport = {
        context: s.context,
        viewport: explorer.relationshipViewport(),
      };
    }
    if (index === 0 && dataViewport && explorer) {
      explorer.restoreRelationshipViewport(
        dataViewport.context,
        dataViewport.viewport,
      );
      dataViewport = undefined;
    }
    setEditing(false);
    setView(index);
    setFocus(props.explorer && !keepTabs ? "workspace" : "views");
    setStatus(`${views[index]} view · no database connected`);
  };
  const footerStatus = () => {
    const current = state();
    if (!current) return status();
    if (current.busy) return current.status;
    if (current.catalogStale) return `Stale schema · refresh required · ${current.status}`;
    if (view() === 2 && relationshipStatus()) return relationshipStatus();
    if (view() === 1 && current.path && /^(SQL · |Value loaded|Refreshed|Verified record|Relationship query)/.test(current.status))
      return `Structure · ${activeName()}`;
    // A previous query's count is not the current table's row count.
    if ((view() !== 3 && current.status.startsWith("SQL · ")) ||
        (view() !== 1 && /^(Structure · |SQLite view sources checked)/.test(current.status)))
      return `${views[view()]} · ${activeName()}`;
    return current.status;
  };
  const openHelp = () => {
    previousFocus = focus();
    setHelp(true);
  };
  const closeHelp = () => {
    setHelp(false);
    setFocus(previousFocus);
  };

  const [relationshipStatus, setRelationshipStatus] = createSignal("");
  let structureKey: ((key: string) => boolean) | undefined;
  let handleRelationships: ((key: WorkspaceKey) => boolean) | undefined;
  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      props.onQuit();
      return;
    }
    if (toolsOpen()) return;
    if (key.ctrl && key.name === "return" && props.explorer && view() === 3) {
      key.preventDefault();
      setEditing(false);
      setFocus("workspace");
      void props.explorer.run(draft());
      return;
    }
    if (key.ctrl || key.meta || key.option) return;
    if (relations()) {
      key.preventDefault();
      const items = linkItems();
      if (key.name === "escape") setRelations(false);
      if (key.name === "up" || key.name === "down")
        setRelationIndex(
          Math.max(
            0,
            Math.min(
              items.length - 1,
              relationIndex() + (key.name === "up" ? -1 : 1),
            ),
          ),
        );
      if (key.name === "end") setRelationIndex(Math.max(0, items.length - 1));
      if (key.name === "home") setRelationIndex(0);
      if (key.name === "return") chooseLink(relationIndex());
      if (linkList && !linkList.isDestroyed && relations()) {
        const y = relationIndex() * 2;
        linkList.scrollTop = reveal(
          linkList.scrollTop,
          linkList.viewport.height,
          y,
          y + 2,
        );
      }
      return;
    }
    if (opening()) {
      if (key.name === "escape") {
        key.preventDefault();
        setOpening(false);
      }
      return;
    }
    if (editing()) {
      if (key.name === "escape") {
        key.preventDefault();
        setEditing(false);
      }
      return;
    }
    if (help()) {
      key.preventDefault();
      if (["escape", "return", "?"].includes(key.name) || key.sequence === "?")
        closeHelp();
      return;
    }
    if (state()?.value) {
      const scroll = renderer.root.findDescendantById("value-scroll") as ScrollBoxRenderable | undefined;
      if (scroll && ["up", "down", "left", "right", "pageup", "pagedown"].includes(key.name)) {
        key.preventDefault();
        const step = key.name.startsWith("page") ? Math.max(1, scroll.height - 1) : 1;
        if (key.name === "left" || key.name === "right") {
          scroll.scrollLeft += key.name === "left" ? -1 : 1;
        } else {
          scroll.scrollTop += key.name.endsWith("up") ? -step : step;
        }
        return;
      }
      if (key.name === "y") {
        key.preventDefault();
        void props.explorer?.copyValue();
        return;
      }
      if (key.name === "p") {
        key.preventDefault();
        void props.explorer?.preview();
        return;
      }
      if (key.name === "escape") {
        key.preventDefault();
        props.explorer?.select(state()?.selected ?? 0);
        if (focus() !== "inspector") setFocus("workspace");
      }
      return;
    }
    if (/^f[1-4]$/.test(key.name)) {
      key.preventDefault();
      selectView(Number(key.name.slice(1)) - 1);
      return;
    }
    if (view() === 2 && handleRelationships?.(key)) return;
    if (view() === 1 && focus() === "workspace" && structureKey?.(key.name)) {
      key.preventDefault(); return;
    }
    if (key.name === "tab") {
      key.preventDefault();
      const order = focusOrder();
      const index = order.indexOf(focus());
      const next =
        order[(index + (key.shift ? -1 : 1) + order.length) % order.length]!;
      if (next === "tables") focusTables();
      else setFocus(next);
      return;
    }
    if (key.name === "escape") {
      key.preventDefault();
      if (state()?.busy) void props.explorer?.cancel();
      else if (state()?.value) props.explorer?.select(state()?.selected ?? 0);
      setFocus("views");
      return;
    }
    if (focus() === "tables") {
      if (key.name === "right") {
        key.preventDefault();
        if (tables().length) void openTable(tableCursor());
        return;
      }
      if (["up", "down", "home", "end"].includes(key.name)) {
        key.preventDefault();
        const items = tables();
        const index = Math.max(
          0,
          items.findIndex((o) => o.name === tableCursor()),
        );
        const next =
          key.name === "home"
            ? 0
            : key.name === "end"
              ? items.length - 1
              : Math.max(
                  0,
                  Math.min(
                    items.length - 1,
                    index + (key.name === "down" ? 1 : -1),
                  ),
                );
        setTableCursor(items[next]?.name ?? "");
        return;
      }
      if (key.name === "return") {
        key.preventDefault();
        if (tables().length) void openTable(tableCursor());
        return;
      }
    }
    // Text entry owns printable characters, including q, /, ? and numbers.
    if (focus() === "search") return;
    if (props.explorer) {
      if (state()?.path && view() !== 2 && key.name === "l") {
        key.preventDefault(); toggleTables(); return;
      }
      if (view() === 0 && state()?.path) {
        if (key.name === "u" && detailsShown() && state()?.page?.rows.length) {
          key.preventDefault(); setTechnical(v => !v); return;
        }
        if (key.name === "d" && state()?.page?.rows.length) {
          key.preventDefault(); toggleDetails(); return;
        }
        if (key.name === "t" && state()?.page?.columns.length) {
          key.preventDefault();
          setToolsOpen(true);
          return;
        }
        if (
          key.name === "x" &&
          (state()?.context.search || state()?.context.filters?.length)
        ) {
          key.preventDefault();
          void props.explorer.setFilters([], "");
          return;
        }
        if (key.name === "home" && focus() === "workspace") {
          key.preventDefault();
          void props.explorer.firstPage();
          return;
        }
        if (key.name === "w") {
          key.preventDefault();
          cycleGrid();
          return;
        }
        if (key.name === "g" && state()?.page?.columns.length) {
          key.preventDefault();
          setEditing(true);
          return;
        }
        if (key.name === "s") {
          key.preventDefault();
          const name = state()?.page?.columns[field()];
          if (name !== undefined) void props.explorer.sort(name);
          return;
        }
      }
      if (key.name === "h") {
        toggleInternal();
        return;
      }
      if (view() === 0 && [",", "."].includes(key.sequence)) {
        void props.explorer.columns(key.sequence === "." ? 1 : -1);
        return;
      }
      if (focus() === "inspector" && view() === 0) {
        if (key.name === "left") {
          key.preventDefault();
          setFocus("workspace");
          return;
        }
        if (["up", "down"].includes(key.name)) {
          key.preventDefault();
          setField(
            Math.max(
              0,
              Math.min(
                (state()?.page?.columns.length ?? 1) - 1,
                field() + (key.name === "down" ? 1 : -1),
              ),
            ),
          );
          return;
        }
        if (key.name === "return") {
          key.preventDefault();
          const c = state()?.page?.columns[field()];
          if (c !== undefined) void props.explorer.inspect(c);
          return;
        }
      }
      if (view() === 3 && key.name === "v" && state()?.execution) {
        key.preventDefault();
        setStatement(!statement());
        return;
      }
      if (
        focus() === "workspace" &&
        view() === 3 &&
        !state()?.presentationFailed &&
        query()?.rows.length
      ) {
        const { row, col } = sqlCell(),
          q = query()!;
        const last = q.rows.length - 1;
        const step = Math.max(
          1,
          (
            renderer.root.findDescendantById("sql-grid") as
              | ScrollBoxRenderable
              | undefined
          )?.viewport.height ?? 1,
        );
        const next = { row, col };
        switch (key.name) {
          case "up":
            next.row--;
            break;
          case "down":
            next.row++;
            break;
          case "left":
            if (col === 0) focusTables();
            else next.col--;
            break;
          case "right":
            next.col++;
            break;
          case "pageup":
            next.row -= step;
            break;
          case "pagedown":
            next.row += step;
            break;
          case "home":
            next.row = 0;
            next.col = 0;
            break;
          case "end":
            next.row = last;
            next.col = q.columns.length - 1;
            break;
          case "return":
          case "i":
            props.explorer.showValue(q.rows[row][col]);
            key.preventDefault();
            return;
          default:
            break;
        }
        if (
          [
            "up",
            "down",
            "left",
            "right",
            "pageup",
            "pagedown",
            "home",
            "end",
          ].includes(key.name)
        ) {
          key.preventDefault();
          setSqlCell({
            row: Math.min(last, Math.max(0, next.row)),
            col: Math.min(q.columns.length - 1, Math.max(0, next.col)),
          });
          return;
        }
      }
      if (focus() === "workspace" && view() !== 0 && key.name === "left") {
        key.preventDefault();
        focusTables();
        return;
      }
      if (key.name === "o") {
        key.preventDefault();
        setOpening(true);
        return;
      }
      if (key.name === "r") {
        key.preventDefault();
        void props.explorer.refresh();
        return;
      }
      if (key.name === "escape" && state()?.busy) {
        key.preventDefault();
        void props.explorer.cancel();
        return;
      }
      if (
        focus() === "workspace" &&
        view() === 0 &&
        ["up", "down"].includes(key.name)
      ) {
        key.preventDefault();
        props.explorer.select(
          key.shift
            ? (key.name === "down" ? Math.max(0, (state()?.page?.rows.length ?? 0) - 1) : 0)
            : (state()?.selected ?? 0) + (key.name === "down" ? 1 : -1),
        );
        return;
      }
      if (
        focus() === "workspace" &&
        view() === 0 &&
        ["pagedown", "pageup"].includes(key.name)
      ) {
        key.preventDefault();
        void props.explorer.page(key.name === "pagedown" ? 1 : -1);
        return;
      }
      if (
        focus() === "workspace" &&
        view() === 0 &&
        ["left", "right"].includes(key.name)
      ) {
        key.preventDefault();
        const last = Math.max(0, (state()?.page?.columns.length ?? 1) - 1);
        if (key.name === "left" && field() === 0) focusTables();
        else if (
          key.name === "right" &&
          field() >= last &&
          state()?.page?.rows.length
        )
          setFocus("inspector");
        else
          setField(
            Math.max(
              0,
              Math.min(last, field() + (key.name === "right" ? 1 : -1)),
            ),
          );
        return;
      }
      if (key.name === "f" && view() === 0 && state()?.page?.rows.length) {
        key.preventDefault();
        openLinks();
        return;
      }
      if (
        ["i", "return"].includes(key.name) &&
        view() === 0 &&
        focus() === "workspace"
      ) {
        key.preventDefault();
        const column = state()?.page?.columns[field()];
        if (column !== undefined) void props.explorer.inspect(column);
        return;
      }
      if (key.name === "e" && view() === 3) {
        key.preventDefault();
        setEditing(true);
        return;
      }
      if (key.name === "b") {
        key.preventDefault();
        void props.explorer.back();
        return;
      }
    }
    const printable = key.sequence;
    if (printable === "[" || printable === "]") {
      key.preventDefault();
      selectView(
        (view() + (printable === "]" ? 1 : -1) + views.length) % views.length,
      );
      return;
    }
    if (key.name === "q") {
      key.preventDefault();
      props.onQuit();
      return;
    }
    if (printable === "?" || key.name === "?") {
      key.preventDefault();
      openHelp();
      return;
    }
    if (printable === "/" || key.name === "/") {
      key.preventDefault();
      setHideTables(false);
      setFocus("search");
      return;
    }
    if (focus() === "views" && /^[1-4]$/.test(printable)) {
      key.preventDefault();
      selectView(Number(printable) - 1, true);
      return;
    }
    if (focus() === "views" && ["left", "right"].includes(key.name)) {
      key.preventDefault();
      selectView(
        (view() + (key.name === "right" ? 1 : -1) + views.length) %
          views.length,
        true,
      );
      return;
    }
    if (focus() === "help" && key.name === "return") {
      key.preventDefault();
      openHelp();
      return;
    }
    if (key.name === "r") {
      key.preventDefault();
      setStatus("Refresh becomes available after database integration.");
    }
  });

  return (
    <box
      id="shell"
      width="100%"
      height="100%"
      flexDirection="column"
      backgroundColor={theme.background}
      border
      borderColor={theme.border}
    >
      <box
        id="shell-content"
        width="100%"
        height="100%"
        flexDirection="column"
        overflow="hidden"
      >
        <Show
          when={!tooSmall()}
          fallback={
            <box flexDirection="column" padding={1} gap={1}>
              <text fg={theme.accent}>SQL EXPLORER</text>
              <text fg={theme.text}>Terminal too small</text>
              <text fg={theme.muted}>
                Resize to at least 64 columns × 18 rows.
              </text>
              <text fg={theme.reference}>
                Current: {size().width} × {size().height} · q / Ctrl+C exit
              </text>
            </box>
          }
        >
          <box
            height={low() || state()?.path && view() !== 2 ? 1 : 3}
            flexShrink={0}
            border={low() || state()?.path ? [] : ["bottom"]}
            borderColor={theme.border}
            flexDirection="row"
            alignItems="center"
            paddingLeft={2}
            paddingRight={2}
            gap={compact() ? 1 : 3}
          >
            <Show when={state()?.path && view() !== 2}>
              <PaneButton side="left" active={sidebarShown()} small={compact() || low()} toggle={toggleTables} />
            </Show>
            <text fg={theme.accent} flexShrink={0}>
              SQL EXPLORER
            </text>
            <text
              fg={theme.muted}
              height={1}
              wrapMode="none"
              truncate
              flexGrow={1}
            >
              {terminalText(
                (compact() ? state()?.path.split("/").at(-1) : state()?.path) ||
                  "no database connected",
              )}
            </text>
            <Show when={!compact()}>
              <text fg={theme.muted}>
                {props.explorer ? "read-only" : "Step 01 / shell"}
              </text>
            </Show>
            <Show when={view() === 0 && state()?.page?.rows.length}>
              <PaneButton side="right" active={detailsShown()} small={compact() || low()} toggle={toggleDetails} />
            </Show>
          </box>
          <box flexGrow={1} flexDirection="row" minHeight={0}
            onMouseDrag={(ev) => {
              if (resizeStart !== undefined) {
                setPaneWidth(boundPane(resizeStart + ev.x));
              } else if (listPress && tableList) {
                tableList.scrollTop = listPress.offset + listPress.y - ev.y;
              }
            }}
            onMouseDragEnd={() => { resizeStart = undefined; listPress = undefined; }}
            onMouseUp={() => { resizeStart = undefined; listPress = undefined; }}
          >
            {/* Kept mounted and hidden: remounting rebuilds the search input, whose native editor memory OpenTUI 0.5.x never frees. */}
            <box
              visible={sidebarShown()}
              width={sidebarWidth() - 1}
              flexShrink={0}
              padding={low() ? 0 : 1}
              flexDirection="column"
              gap={compact() || size().height < 30 ? 0 : 1}
            >
              <text height={1} flexShrink={0} fg={focus() === "tables" ? theme.accent : theme.muted}>
                {focus() === "tables" ? "TABLES · ↑↓ Enter" : "TABLES"}
              </text>
              <Show
                when={state()?.objects.some((o) =>
                  ["shadow", "internal"].includes(o.kind),
                )}
              >
                <box height={1} flexShrink={0} onMouseDown={toggleInternal}>
                  <text fg={theme.reference}>
                    {showInternal() ? "Hide internal (h)" : "Show internal (h)"}
                  </text>
                </box>
              </Show>
              <box
                height={3}
                flexShrink={0}
                border
                borderColor={focus() === "search" ? theme.accent : theme.border}
                paddingLeft={1}
                paddingRight={1}
                onMouseDown={() => setFocus("search")}
              >
                <input
                  id="table-search"
                  width="100%"
                  placeholder="/ find table"
                  placeholderColor={theme.muted}
                  value={search()}
                  onInput={setSearch}
                  onSubmit={() => {
                    const name = tables()[0]?.name;
                    if (name !== undefined) {
                      setFocus("workspace");
                      void openTable(name);
                    }
                  }}
                  focused={focus() === "search" && !help() && sidebarShown()}
                  textColor={theme.text}
                  backgroundColor={theme.background}
                  focusedBackgroundColor={theme.selected}
                />
              </box>
              <Show
                when={state()?.path}
                fallback={
                  <text fg={theme.muted}>
                    {search() ? "No tables loaded." : "No database open."}
                  </text>
                }
              >
                <scrollbox
                  id="table-list"
                  ref={(box: ScrollBoxRenderable) => {
                    tableList = box;
                    tableWindow.attach(box);
                  }}
                  scrollbarOptions={scrollbar}
                  flexGrow={1}
                  minHeight={0}
                  contentOptions={{ flexDirection: "column" }}
                >
                  <box
                    height={Math.max(1, tables().length * tableHeight())}
                    width="100%"
                    flexShrink={0}
                  >
                    <Show when={!tables().length}>
                      <text fg={theme.muted}>
                        {search()
                          ? "No matching objects"
                          : "No visible objects"}
                      </text>
                    </Show>
                    <Index each={tableRows()}>
                      {(i) => {
                        const item = () => tables()[i()];
                        const active = () =>
                          item()?.name ===
                          (focus() === "tables"
                            ? tableCursor()
                            : activeName());
                        return (
                          <box
                            position="absolute"
                            top={i() * tableHeight()}
                            left={0}
                            right={1}
                            height={tableHeight()}
                            overflow="hidden"
                            backgroundColor={
                              active() ? theme.selected : theme.background
                            }
                            onMouseDown={(ev) => {
                              const name = item()?.name;
                              listPress = name === undefined ? undefined : { name, y: ev.y, offset: tableList!.scrollTop };
                            }}
                            onMouseUp={() => {
                              const name = listPress?.name;
                              listPress = undefined;
                              if (name === undefined || name !== item()?.name) return;
                              setTableCursor(name);
                              setFocus("tables");
                              if (view() === 1) void openTable(name);
                              else void props.explorer?.table(name);
                            }}
                          >
                            <text
                              height={1}
                              wrapMode="none"
                              truncate
                              fg={active() ? theme.accent : theme.text}
                            >
                              {focus() === "tables" && active()
                                ? "›"
                                : item()?.kind === "view"
                                  ? "◇"
                                  : "▦"}
                              {item()?.diagnostic ? "!" : " "}
                              {terminalText(item()?.name || '""')}
                              {item()?.diagnostic && !compact()
                                ? " · unavailable"
                                : ""}
                              {["virtual", "shadow", "internal"].includes(
                                item()?.kind,
                              )
                                ? ` · ${item()?.kind}`
                                : ""}
                            </text>
                          </box>
                        );
                      }}
                    </Index>
                  </box>
                </scrollbox>
              </Show>
              <Show when={!state()?.path}>
                <box flexGrow={1} />
              </Show>
              <Show when={props.explorer}>
                <box height={1} flexShrink={0} onMouseDown={() => setOpening(true)}>
                  <text fg={theme.reference}>[Open database] o</text>
                </box>
                <box height={1} flexShrink={0} onMouseDown={() => void props.explorer?.refresh()}>
                  <text fg={theme.reference}>[Refresh] r</text>
                </box>
                <Show when={state()?.busy}>
                  <box height={1} flexShrink={0} onMouseDown={() => void props.explorer?.cancel()}>
                    <text fg={theme.accent}>[Cancel]</text>
                  </box>
                </Show>
              </Show>
              <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={openHelp}>? help</text>
            </box>
            <box
              id="tables-divider"
              visible={sidebarShown()}
              width={1}
              flexShrink={0}
              justifyContent="center"
              backgroundColor={theme.panel}
              onMouseDown={(ev) => { resizeStart = sidebarWidth() - ev.x; }}
            >
              <box flexGrow={1} border={["left"]} borderColor={theme.border} />
              <text height={1} flexShrink={0} fg={theme.reference}>↔</text>
              <box flexGrow={1} border={["left"]} borderColor={theme.border} />
            </box>
            <box flexGrow={1} minWidth={0} flexDirection="column">
              <box
                id="view-tabs"
                height={low() ? 1 : 3}
                flexShrink={0}
                border={low() ? [] : ["bottom"]}
                borderColor={focus() === "views" ? theme.accent : theme.border}
                flexDirection="row"
                paddingLeft={1}
                alignItems="center"
                gap={compact() ? 0 : 1}
              >
                <For each={views}>
                  {(name, index) => (
                    <box
                      id={`tab-${name.toLowerCase()}`}
                      paddingLeft={1}
                      paddingRight={1}
                      height={1}
                      backgroundColor={
                        view() === index()
                          ? theme.selected
                          : hovered() === index()
                            ? theme.panel
                            : theme.background
                      }
                      onMouseOver={() => setHovered(index())}
                      onMouseOut={() => setHovered(null)}
                      onMouseDown={() => selectView(index())}
                    >
                      <text
                        fg={
                          view() === index()
                            ? theme.accent
                            : hovered() === index()
                              ? theme.reference
                              : theme.muted
                        }
                      >
                        {index() + 1}{" "}
                        {size().width < 75 && sidebarShown()
                          ? ["Data", "Schema", "Links", "SQL"][index()]
                          : name}
                      </text>
                    </box>
                  )}
                </For>
              </box>
              <box
                id="workspace"
                flexGrow={1}
                minHeight={0}
                flexDirection="row"
                onMouseDown={() => {
                  if (!state()?.path) setFocus("workspace");
                }}
              >
                <Show
                  when={props.explorer && state()?.path}
                  fallback={
                    <>
                      <box
                        flexGrow={1}
                        minWidth={0}
                        flexDirection="column"
                        padding={compact() ? 1 : 2}
                        gap={1}
                      >
                        <text
                          fg={
                            focus() === "workspace" ? theme.accent : theme.text
                          }
                        >
                          {focus() === "workspace" ? "› " : ""}
                          {views[view()]}
                        </text>
                        <text fg={theme.muted}>
                          {descriptions[views[view()]!]}
                        </text>
                        <box height={1} />
                        <text fg={theme.accent}>No database connected</text>
                        <Show when={props.explorer}>
                          <text fg={theme.reference} onMouseDown={() => setOpening(true)}>
                            [Open database] o
                          </text>
                          <text fg={theme.muted}>Browse a local SQLite file in read-only mode.</text>
                        </Show>
                      </box>
                      <Show when={size().width >= 120 && view() === 0}>
                        <box
                          width={30}
                          flexShrink={0}
                          flexDirection="column"
                          padding={2}
                          border={["left"]}
                          borderColor={theme.border}
                          backgroundColor={theme.panel}
                          gap={1}
                        >
                          <text fg={theme.identity}>ROW INSPECTOR</text>
                          <text fg={theme.muted}>No row selected.</text>
                          <text fg={theme.muted}>
                            Typed values and connected records will appear here.
                          </text>
                        </box>
                      </Show>
                    </>
                  }
                >
                  <box
                    flexGrow={1}
                    minWidth={0}
                    minHeight={0}
                    visible={view() === 2}
                  >
                    <RelationshipWorkspace
                      explorer={props.explorer!}
                      state={() => state()!}
                      width={() => size().width}
                      height={() => size().height}
                      active={() => view() === 2}
                      status={setRelationshipStatus}
                      returnToData={() => selectView(0)}
                      openTable={(name, tab) => {
                        selectView(tab);
                        void openTable(name);
                      }}
                      register={(fn) => {
                        handleRelationships = fn;
                        return () => {
                          if (handleRelationships === fn)
                            handleRelationships = undefined;
                        };
                      }}
                    />
                  </box>
                  {/* Hidden rather than unmounted on Relationships, for the same editor-memory reason. */}
                  <box
                    visible={view() !== 2}
                    flexGrow={1}
                    minWidth={0}
                    minHeight={0}
                  >
                    <ExplorerContent
                      registerStructure={fn => { structureKey = fn; }}
                      spacious={() => size().height >= 36}
                      openLinks={openLinks}
                      showStatement={statement}
                      toggleStatement={() => setStatement(!statement())}
                      sqlCell={sqlCell}
                      selectSqlCell={(row, col) => {
                        setEditing(false);
                        setSqlCell({ row, col });
                        setFocus("workspace");
                      }}
                      showInternal={showInternal}
                      explorer={props.explorer!}
                      state={() => state()!}
                      workspaceFocused={() => focus() === "workspace"}
                      gridMode={gridMode}
                      cycleGrid={cycleGrid}
                      openTools={() => setToolsOpen(true)}
                      setField={setField}
                      field={field}
                      inspectorFocused={() => focus() === "inspector"}
                      onGridFocus={() => setFocus("workspace")}
                      onInspectorFocus={() => setFocus("inspector")}
                      view={view}
                      editing={editing}
                      setEditing={setEditing}
                      draft={draft}
                      setDraft={setDraft}
                      width={workspaceWidth}
                      technical={technical}
                      toggleTechnical={() => setTechnical(v => !v)}
                      detailsShown={detailsShown}
                      toggleDetails={toggleDetails}
                      low={low}
                    />
                  </box>
                </Show>
              </box>
            </box>
          </box>
          <box
            height={low() ? 1 : 2}
            flexShrink={0}
            border={low() ? [] : ["top"]}
            borderColor={theme.border}
            paddingLeft={1}
            flexDirection="row"
            gap={2}
          >
            <text
              fg={theme.muted}
              height={1}
              wrapMode="none"
              truncate
              flexGrow={1}
            >
              {terminalText(footerStatus())}
            </text>
            <Show when={!compact()}>
              <text fg={theme.reference}>focus: {focus()} </text>
            </Show>
          </box>
          <box
            height={1}
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            flexDirection="row"
            gap={2}
          >
            <text fg={theme.muted}>
              {view() === 2 && props.explorer
                ? "F1–F4 views · 1–3 modes · q exit"
                : view() === 1 && state()?.path
                ? size().width >= 100 ? "↑↓ select · d Details · j Open link · n Next · b Back · / tables · q exit" : "↑↓ select · Enter details · b Back · q exit"
                : size().width < 75
                ? "F1–F4 views · / search · i inspect · q exit"
                : "[ ] / F1–F4 views · ←→ panels · / search · i inspect · q exit"}
            </text>
            <box flexGrow={1} />
            <box
              id="help-action"
              backgroundColor={
                focus() === "help" ? theme.selected : theme.background
              }
              onMouseDown={openHelp}
            >
              <text fg={focus() === "help" ? theme.accent : theme.reference}>
                ? help
              </text>
            </box>
          </box>
        </Show>
        <Show when={toolsOpen() && props.explorer && state()}>
          <DataTools
            explorer={props.explorer!}
            state={state()!}
            field={field()}
            close={() => setToolsOpen(false)}
          />
        </Show>
        <Show when={relations()}>
          <box
            position="absolute"
            top={4}
            left={4}
            width={Math.max(40, size().width - 8)}
            height={Math.min(20, size().height - 6)}
            border
            borderColor={theme.accent}
            backgroundColor={theme.panel}
            padding={1}
            flexDirection="column"
          >
            <text fg={theme.accent}>
              CONNECTED RECORDS · ↑ ↓ Enter · Esc closes
            </text>
            <scrollbox
              scrollbarOptions={scrollbar}
              flexGrow={1}
              ref={(box: ScrollBoxRenderable) => {
                linkList = box;
                linkWindow.attach(box);
              }}
            >
              <box
                height={Math.max(3, linkItems().length * 2)}
                width="100%"
                flexShrink={0}
              >
                <Index each={linkRows()}>
                  {(i) => (
                    <box
                      position="absolute"
                      left={0}
                      top={i() * 2}
                      width="100%"
                      height={2}
                      overflow="hidden"
                      backgroundColor={
                        i() === relationIndex() ? theme.selected : theme.panel
                      }
                      onMouseDown={() => chooseLink(i())}
                    >
                      <text
                        fg={
                          linkItems()[i()]?.action
                            ? theme.reference
                            : theme.muted
                        }
                      >
                        {terminalText(linkItems()[i()]?.label ?? "")}
                      </text>
                    </box>
                  )}
                </Index>
                <Show when={!declared().length}>
                  <text fg={theme.muted}>
                    {state()?.objects.find(o => o.name === state()?.context.table)?.diagnostic ? "Relationship metadata unavailable" : state()?.objects.find(o => o.name === state()?.context.table)?.kind === "view"
                      ? "Views do not declare foreign keys. Open the source table to explore its links."
                      : "No declared foreign keys connect this table."}
                  </text>
                </Show>
              </box>
            </scrollbox>
          </box>
        </Show>
        <Show when={opening()}>
          <box
            position="absolute"
            top={4}
            left={4}
            width={Math.max(40, size().width - 8)}
            height={8}
            border
            borderColor={theme.accent}
            backgroundColor={theme.panel}
            padding={1}
            flexDirection="column"
            gap={1}
          >
            <text fg={theme.accent}>
              OPEN SQLITE FILE · Enter opens · Esc closes
            </text>
            <input
              id="file-path"
              placeholder="/absolute/path/to/database.sqlite"
              value={file()}
              onInput={setFile}
              focused
              onSubmit={() => {
                setOpening(false);
                void props.explorer?.open(file());
              }}
              textColor={theme.text}
            />
            <text fg={theme.muted}>
              Existing files only · read-only · no automatic database creation
            </text>
          </box>
        </Show>
        <Show when={help()}>
          <box
            position="absolute"
            top={Math.max(0, Math.floor((size().height - 16) / 2))}
            left={Math.max(0, Math.floor((size().width - 62) / 2))}
            width={Math.min(size().width, 62)}
            height={Math.min(size().height, 16)}
            border
            borderColor={theme.accent}
            backgroundColor={theme.panel}
            padding={1}
            flexDirection="column"
            gap={0}
          >
            <text fg={theme.accent}>
              {props.explorer ? "HELP / SQLite explorer" : "HELP / Step 01"}
            </text>
            <text fg={theme.text}>
              [ ] Previous / next view · F1–F4 Direct view
            </text>
            <text fg={theme.text}>
              1–4 / ← → Switch view when tabs have focus
            </text>
            <text fg={theme.text}>
              l Tables · d Details · ←→ Columns / panels
            </text>
            <text fg={theme.text}>/ Focus table search</text>
            <text fg={theme.text}>Esc Leave search / close help · Row search ignores ASCII case only</text>
            <text fg={theme.text}>
              q / Ctrl+C Exit (q stays text while editing)
            </text>
            <text fg={theme.muted}>
              {props.explorer
                ? "Shift+↑↓ page edges · PgUp/Dn pages · Home first page · t filters/export · w widths · g search · s sort · r refresh · b back · f related"
                : "Database operations are not connected yet."}
            </text>
            <box onMouseDown={closeHelp}>
              <text fg={theme.reference}>[ Enter / Esc ] Close help</text>
            </box>
          </box>
        </Show>
      </box>
    </box>
  );
}
