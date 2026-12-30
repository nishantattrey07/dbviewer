import type { DBObject, ForeignKey } from "../database/protocol";
export interface RelationAction {
  fk: ForeignKey;
  target: string;
  label: string;
  forward: boolean;
}
export function relationActions(
  objects: DBObject[],
  table: string,
): RelationAction[] {
  return objects.flatMap((o) =>
    o.foreignKeys.filter(fk => fk.resolved).flatMap((fk) => [
      ...(fk.child === table
        ? [
            {
              fk,
              target: fk.parent,
              forward: true,
              label: `→ ${fk.parent} (${fk.from.join(", ")} → ${fk.to.join(", ")})`,
            },
          ]
        : []),
      ...(fk.parent === table
        ? [
            {
              fk,
              target: fk.child,
              forward: false,
              label: `← ${fk.child} (${fk.from.join(", ")})`,
            },
          ]
        : []),
    ]),
  );
}
