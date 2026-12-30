import type { ScrollBoxRenderable } from "@opentui/core";
import { For, Show, createMemo, createSignal, onMount, onCleanup, type Accessor } from "solid-js";
import { terminalText, type DBObject, type SourceRead } from "../database/protocol";
import { edgeSummary } from "../graph/layout";
import type { Explorer } from "../session/explorer";
import { theme, scrollbar } from "./theme";

const label = (s: string) => terminalText(s || '""');
export function Structure(p: {
  item: DBObject;
  explorer: Explorer;
  width: Accessor<number>;
  spacious: Accessor<boolean>;
  register: (fn?: (key: string) => boolean) => void;
  onFocus: () => void;
}) {
  const o = p.item,
    view = o.kind === "view";
  const initial = Math.max(0, o.columns.findIndex(c => c.name === p.explorer.state.structureColumn));
  const [cursor, setCursor] = createSignal(initial);
  const [hidden, setHidden] = createSignal(false);
  const [panelWidth, setPanelWidth] = createSignal(40);
  const [linkIndex, setLinkIndex] = createSignal(0);
  const [canBack, setCanBack] = createSignal(!!p.explorer.state.schemaTrail?.length);
  const outgoing = new Set(o.foreignKeys.flatMap(f => f.from));
  const incoming = view ? [] : p.explorer.state.objects.flatMap(t =>
    t.foreignKeys.filter(f => f.parent === o.name));
  const [mode, setMode] = createSignal<
    "columns" | "definition" | "sources" | "keys"
  >("columns");
  const [expanded, setExpanded] = createSignal(false);
  const [checking, setChecking] = createSignal(false);
  const [sources, setSources] = createSignal<SourceRead[]>();
  const wide = () => p.width() >= 92;
  const field = () => o.columns[cursor()];
  const links = createMemo(() => {
    const col = field()?.name;
    if (col === undefined || mode() !== "columns") return [];
    const result: { description: string; dest?: { name: string; column: string } }[] = [];
    for (const reverse of [false, true]) {
      for (const fk of reverse ? incoming : o.foreignKeys) {
        const terms = reverse ? fk.to : fk.from;
        terms.forEach((term, i) => {
          if (term !== col) return;
          const name = reverse ? fk.child : fk.parent;
          const column = reverse ? fk.from[i] : fk.to[i];
          const dest = fk.resolved && column != null ? { name, column } : undefined;
          const prefix = reverse ? "Referenced by" : "References";
          result.push({ dest, description: `${prefix} ${label(name)}.${column == null ? "?" : label(column)} · ${i+1}/${terms.length}` +
            (dest ? "" : ` · unresolved: ${terminalText(fk.reason ?? "unverified")}`) });
        });
      }
    }
    return result;
  });
  const step = () => (p.spacious() ? 2 : 1);
  let scroll: ScrollBoxRenderable | undefined;
  let disposed = false;
  const change = (next: ReturnType<typeof mode>) => {
    p.onFocus();
    setMode(next);
    if (scroll) scroll.scrollTop = 0;
    if (next === "sources" && !sources() && !p.explorer.state.busy) {
      setChecking(true);
      void p.explorer.viewSources(o).then((names) => {
        if (!disposed) {
          setSources(names);
          setChecking(false);
        }
      });
    }
  };
  const move = (i: number) => {
    const last = mode() === "sources" ? sources()?.length : o.columns.length;
    setLinkIndex(0);
    setCursor(Math.max(0, Math.min((last ?? 0) - 1, i)));
    scroll?.scrollChildIntoView(`schema-${cursor()}`);
  };
  const follow = (read: SourceRead) => {
    if (!p.explorer.state.catalogStale && read.schema === "main") p.explorer.selectStructure(read.name);
  };
  const choose = (next: ReturnType<typeof mode>) => {
    setLinkIndex(0);
    setCursor(0);
    setExpanded(false);
    change(next);
  };
  onMount(() => { if (initial) queueMicrotask(() => { if (!disposed) move(initial); }); });
  const navigate = (back = false) => {
    const dest = links()[linkIndex()]?.dest;
    if (!back && !dest) return;
    const next = p.explorer.navigateColumn(field()?.name ?? "", back ? undefined : dest);
    if (next?.name === o.name && !disposed) {
      choose("columns");
      move(o.columns.findIndex(c => c.name === next.column));
      setCanBack(!!p.explorer.state.schemaTrail?.length);
    }
  };
  const toggle = () => wide() ? setHidden(v => !v) : setExpanded(v => !v);
  const resize = (delta: number) => setPanelWidth(w => Math.min(Math.floor(p.width()/2), Math.max(30, w+delta)));
  p.register((key) => {
    if (key === "b" && canBack()) navigate(true);
    else if (key === "d" && mode() === "columns") toggle();
    else if (wide() && mode() === "columns" && (key === "-" || key === "=")) resize(key === "-" ? -4 : 4);
    else if (key === "n" && mode() === "columns" && links().length) {
      setLinkIndex(i => (i + 1) % links().length);
      setHidden(false); setExpanded(true);
    }
    else if (key === "j" && mode() === "columns" && links().length) navigate();
    else if (key === "escape" && expanded()) setExpanded(false);
    else if (key === "c" || key === "escape") choose("columns");
    else if (key === "v") choose("definition");
    else if (key === "s" && view) choose("sources");
    else if (key === "k" && !view) choose("keys");
    else if (key === "y" && o.sql) void p.explorer.copyDefinition(o);
    else if (key === "return" && mode() === "columns") { setHidden(false); setExpanded((x) => !x); }
    else if (key === "return" && mode() === "sources") {
      const name = sources()?.[cursor()];
      if (name !== undefined) follow(name);
    } else if (
      scroll &&
      ["up", "down", "home", "end", "pageup", "pagedown"].includes(key)
    ) {
      const delta =
        key === "home"
          ? -Infinity
          : key === "end"
            ? Infinity
            : (key.endsWith("up") ? -1 : 1) *
              (key.startsWith("page")
                ? Math.max(1, scroll.viewport.height - 1)
                : 1);
      if (mode() === "columns" || mode() === "sources")
        move(
          cursor() +
            Math.sign(delta) *
              Math.ceil(Math.abs(delta) / (mode() === "columns" ? step() : 1)),
        );
      else
        scroll.scrollTop = Math.max(
          0,
          Math.min(scroll.scrollHeight, scroll.scrollTop + delta),
        );
    } else return false;
    return true;
  });
  onCleanup(() => {
    disposed = true;
    p.register(undefined);
  });
  const rules = (c: DBObject["columns"][number]) =>
    [
      outgoing.has(c.name) ? "FK" : "",
      c.pk ? `PK ${c.pk}` : "",
      c.notnull ? "NOT NULL" : "",
      ["", "hidden", "generated · virtual", "generated · stored"][c.hidden],
      c.default !== null ? `DEFAULT ${terminalText(c.default)}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const details = () => (
    <Show when={field()}>
      {(c: Accessor<DBObject["columns"][number]>) => (
        <box flexDirection="column" flexShrink={0} gap={wide() ? 1 : 0}>
          <box flexDirection="row" height={1} flexShrink={0}>
            <text fg={theme.accent} onMouseDown={toggle}>Column Details [d]</text>
            <Show when={wide()}>
              <text fg={theme.reference} onMouseDown={() => resize(-4)}> [−]</text>
              <text fg={theme.reference} onMouseDown={() => resize(4)}> [+]</text>
            </Show>
          </box>
          <text fg={theme.accent}>
            {cursor()+1}/{o.columns.length} · {label(c().name)}
          </text>
          <text fg={theme.text}>
            Type: {terminalText(c().type || "Not declared")}
          </text>
          <Show when={rules(c())}>
            <text>{rules(c())}</text>
          </Show>
          <Show when={links()[linkIndex()]}>
            {(link: Accessor<ReturnType<typeof links>[number]>) => <>
              <text fg={theme.reference}>{link().description}</text>
              <box flexDirection="row" flexShrink={0} height={1}>
                <Show when={link().dest}><text fg={theme.reference} onMouseDown={() => navigate()}>[j Open] </text></Show>
                <Show when={links().length > 1}>
                  <text fg={theme.reference} onMouseDown={() => setLinkIndex(i => (i+1)%links().length)}>[n Next {linkIndex()+1}/{links().length}]</text>
                </Show>
              </box>
            </>}
          </Show>
          <For each={o.indexes.filter(i => i.columns.some(t => t[5] && t[2] === c().name))}>
            {(idx) => <text>Index: {label(idx.name)}</text>}
          </For>
        </box>
      )}
    </Show>
  );
  return (
    <box
      flexGrow={1}
      minHeight={0}
      flexDirection="column"
      onMouseDown={p.onFocus}
    >
      <text
        height={1}
        flexShrink={0}
        truncate
        wrapMode="none"
        fg={theme.accent}
      >
        {canBack() ? "[b Back] " : ""}
        {o.kind.toUpperCase()} · {label(o.name)}
        {o.strict ? " · STRICT" : ""}
        {o.withoutRowid ? " · WITHOUT ROWID" : ""}
      </text>
      <box
        flexDirection="row"
        gap={1}
        height={1}
        marginTop={p.spacious() ? 1 : 0}
        marginBottom={p.spacious() ? 1 : 0}
        flexShrink={0}
      >
        <For
          each={["columns", view ? "sources" : "keys", "definition"] as const}
        >
          {(tab) => (
            <text
              id={`structure-${tab}`}
              fg={mode() === tab ? theme.accent : theme.reference}
              bg={mode() === tab ? theme.selected : theme.background}
              onMouseDown={() => choose(tab)}
            >
              {tab === "columns"
                ? "[c Columns]"
                : tab === "sources"
                  ? "[s Sources]"
                  : tab === "keys"
                    ? "[k Keys]"
                    : wide()
                      ? "[v STORED DEFINITION]"
                      : "[v SQL]"}
            </text>
          )}
        </For>
        <Show when={wide() && hidden() && mode() === "columns"}>
          <text fg={theme.reference} onMouseDown={toggle}>[d Details]</text>
        </Show>
        <Show when={o.sql}>
          <text
            fg={theme.reference}
            id="copy-definition"
            onMouseDown={() => void p.explorer.copyDefinition(o)}
          >
            {wide() ? "[y Copy SQL]" : "[y Copy]"}
          </text>
        </Show>
      </box>
      <Show when={o.diagnostic}>
        <text fg={theme.error}>
          Metadata unavailable · {terminalText(o.diagnostic!)}
        </text>
      </Show>
      <Show when={mode() === "columns" && !o.diagnostic}>
        <text
          fg={theme.identity}
          height={1}
          flexShrink={0}
          truncate
          wrapMode="none"
        >
          COLUMNS ({o.columns.length})
          {view
            ? " · View output"
            : `   INDEXES (${o.indexes.length})   FOREIGN KEYS (${o.foreignKeys.length})`}
        </text>
      </Show>
      <box flexGrow={1} minHeight={0} flexDirection="row">
        <box flexGrow={1} minWidth={0} flexDirection="column">
          <Show when={mode() === "columns" && !o.diagnostic}>
            <box
              height={1}
              flexShrink={0}
              flexDirection="row"
              backgroundColor={theme.selected}
              marginBottom={p.spacious() ? 1 : 0}
            >
              <text width={6}> #</text>
              <text width="42%">Column</text>
              <text width={wide() ? 16 : 12}>Type</text>
              <Show when={!view && p.width() >= 70}>
                <text>Constraints</text>
              </Show>
            </box>
          </Show>
          <scrollbox
            ref={scroll}
            id="schema-scroll"
            scrollbarOptions={scrollbar}
            flexGrow={1}
            minHeight={0}
            contentOptions={{ flexDirection: "column" }}
          >
            <Show when={mode() === "columns" && !o.diagnostic}>
              <For each={o.columns}>
                {(c, i) => (
                  <box
                    id={`schema-${i()}`}
                    height={step()}
                    flexShrink={0}
                    flexDirection="row"
                    onMouseDown={() => {
                      setLinkIndex(0);
                      setCursor(i());
                      setExpanded(true);
                    }}
                  >
                    <box
                      flexDirection="row"
                      height={1}
                      width="100%"
                      backgroundColor={
                        i() === cursor() ? theme.selected : theme.background
                      }
                    >
                      <text width={6} fg={theme.muted}>
                        {i() === cursor() ? "› " : "  "}
                        {i() + 1}
                      </text>
                      <text
                        width="42%"
                        height={1}
                        paddingRight={1}
                        truncate
                        wrapMode="none"
                        fg={i() === cursor() ? theme.accent : theme.text}
                      >
                        {label(c.name)}
                      </text>
                      <text
                        width={wide() ? 16 : 12}
                        height={1}
                        truncate
                        wrapMode="none"
                        fg={theme.reference}
                      >
                        {terminalText(c.type || "—")}
                      </text>
                      <Show when={!view && p.width() >= 70}>
                        <text height={1} truncate wrapMode="none">
                          {rules(c)}
                        </text>
                      </Show>
                    </box>
                  </box>
                )}
              </For>
            </Show>
            <Show when={mode() === "sources"}>
              <text fg={theme.identity}>
                SQLite reads · includes indirect sources
              </text>
              <Show when={!sources()}>
                <text fg={theme.accent}>
                  {checking()
                    ? "Checking sources…"
                    : "Sources unavailable · s retry"}
                </text>
              </Show>
              <text fg={theme.muted}>
                Enter opens a confirmed source. See SQL for join and filter conditions.
              </text>
              <Show when={sources()?.length === 0}>
                <text>No source objects reported by SQLite.</text>
              </Show>
              <For each={sources()}>
                {(read, i) => (
                  <text
                    id={`schema-${i()}`}
                    fg={cursor() === i() ? theme.accent : theme.reference}
                    onMouseDown={() => follow(read)}
                  >
                    {cursor() === i() ? "› " : "  "}
                    {label(read.name)} ·{" "}
                    {read.schema === null ? "schema unconfirmed" : p.explorer.state.objects.find((o) => o.name === read.name)
                      ?.kind ?? "not in catalog"}
                  </text>
                )}
              </For>
            </Show>
            <Show when={mode() === "keys" && !o.diagnostic}>
              <text fg={theme.identity}>PRIMARY KEY</text>
              <text>
                {o.columns
                  .filter((c) => c.pk)
                  .sort((a, b) => a.pk - b.pk)
                  .map((c) => label(c.name))
                  .join(", ") || "None declared"}
              </text>
              <text marginTop={1} fg={theme.identity}>
                FOREIGN KEYS ({o.foreignKeys.length})
              </text>
              <For each={o.foreignKeys}>
                {(fk) => (
                  <text fg={theme.reference}>
                    {terminalText(edgeSummary(fk))} · update{" "}
                    {terminalText(fk.onUpdate)} · delete{" "}
                    {terminalText(fk.onDelete)}
                  </text>
                )}
              </For>
              <text marginTop={1} fg={theme.identity}>
                INDEXES ({o.indexes.length})
              </text>
              <For each={o.indexes}>
                {(idx) => (
                  <box flexDirection="column" marginBottom={1} flexShrink={0}>
                    <text fg={theme.accent}>
                      {label(idx.name)} {idx.unique ? "UNIQUE" : ""}{" "}
                      {idx.partial ? "PARTIAL" : ""} · {idx.origin === "pk" ? "primary key" : idx.origin === "u" ? "unique constraint" : "created index"}
                    </text>
                    <text>
                      {idx.columns
                        .filter((r) => r[5])
                        .map(
                          (r) =>
                            terminalText(
                              r[1] === -2
                                ? "expression (see SQL)"
                                : String(r[2] ?? "rowid"),
                            ) +
                            (r[3] ? " DESC" : " ASC") +
                            " COLLATE " +
                            terminalText(String(r[4] ?? "unknown")),
                        )
                        .join(", ")}
                    </text>
                    <Show when={idx.columns.some(r => !r[5])}>
                      <text fg={theme.muted}>Auxiliary: {idx.columns.filter(r => !r[5]).map(r => label(String(r[2] ?? "rowid"))).join(", ")}</text>
                    </Show>
                    <text>
                      {terminalText(idx.sql ?? "automatic index", true)}
                    </text>
                  </box>
                )}
              </For>
            </Show>
            <Show when={mode() === "definition"}>
              <text fg={theme.identity}>STORED DEFINITION · {o.kind}</text>
              <text marginTop={1}>
                {terminalText(o.sql || "Definition unavailable", true)}
              </text>
              <For each={o.triggers}>
                {(t) => (
                  <box flexDirection="column" flexShrink={0} marginTop={1}>
                    <text fg={theme.identity}>TRIGGER · {label(t.name)}</text>
                    <text>{terminalText(t.sql, true)}</text>
                  </box>
                )}
              </For>
            </Show>
          </scrollbox>
        </box>
        <Show when={wide() && !hidden() && !o.diagnostic && mode() === "columns"}>
          <scrollbox
            width={Math.min(panelWidth(), Math.floor(p.width()/2))}
            flexShrink={0}
            border={["left"]}
            borderColor={theme.border}
            paddingLeft={2}
            paddingRight={1}
            scrollbarOptions={scrollbar}
          >
            {details()}
            <Show when={expanded() && field()}>
              <text fg={theme.reference}>
                Default:{" "}
                {field()!.default === null
                  ? "Not declared"
                  : terminalText(field()!.default!)}
              </text>
            </Show>
            <text
              marginTop={1}
              fg={theme.reference}
              onMouseDown={() => choose(view ? "sources" : "keys")}
            >
              {view ? "[s Explore sources]" : "[k Keys and indexes]"}
            </text>
          </scrollbox>
        </Show>
      </box>
      <Show when={!wide() && expanded() && mode() === "columns"}>
        <scrollbox height={6} flexShrink={0} scrollbarOptions={scrollbar}>
          {details()}
        </scrollbox>
      </Show>
    </box>
  );
}
