// domain/kube/taint.ts — one spelling of a taint, KEY[=VALUE]:EFFECT, shared by the tool that puts a
// taint on a node and the tool that lets a workload tolerate it, so the string a node carries is the
// string a workload names. Pure: no kubectl.

export const TAINT_EFFECTS = ["NoSchedule", "PreferNoSchedule", "NoExecute"] as const;
export type TaintEffect = (typeof TAINT_EFFECTS)[number];

export interface Taint {
  key: string;
  /** Empty when the taint has no value. */
  value: string;
  effect: TaintEffect;
}

export interface Toleration {
  key?: string;
  operator?: string;
  value?: string;
  effect?: string;
  tolerationSeconds?: number;
}

const KEY = /^[A-Za-z0-9]([A-Za-z0-9._/-]*[A-Za-z0-9])?$/;
const VALUE = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;

/** Parse KEY[=VALUE]:EFFECT; throws an Error saying what is wrong with the text. */
export function parseTaint(text: string): Taint {
  const colon = text.lastIndexOf(":");
  if (colon <= 0) throw new Error(`'${text}' is not KEY[=VALUE]:EFFECT (effect: ${TAINT_EFFECTS.join(", ")})`);
  const head = text.slice(0, colon);
  const effect = text.slice(colon + 1);
  if (!(TAINT_EFFECTS as readonly string[]).includes(effect)) {
    throw new Error(`'${effect}' is not a taint effect (use ${TAINT_EFFECTS.join(", ")})`);
  }
  const eq = head.indexOf("=");
  const key = eq === -1 ? head : head.slice(0, eq);
  const value = eq === -1 ? "" : head.slice(eq + 1);
  if (!KEY.test(key)) throw new Error(`'${key}' is not a valid taint key`);
  if (eq !== -1 && !VALUE.test(value)) throw new Error(`'${value}' is not a valid taint value`);
  return { key, value, effect: effect as TaintEffect };
}

export function formatTaint(t: { key: string; value?: string; effect: string }): string {
  return `${t.key}${t.value ? `=${t.value}` : ""}:${t.effect}`;
}

/** The taints a node object (kubectl get node -o json) carries, in its spelling. */
export function taintsOfNodeJson(json: string): string[] {
  const node = JSON.parse(json) as { spec?: { taints?: Array<{ key: string; value?: string; effect: string }> } };
  return (node.spec?.taints ?? []).map(formatTaint);
}

/** The taints of a node object with this key and effect, whatever their value, in the tool's spelling: what a removal drops. */
export function taintsMatching(json: string, key: string, effect: string): string[] {
  const node = JSON.parse(json) as { spec?: { taints?: Array<{ key: string; value?: string; effect: string }> } };
  return (node.spec?.taints ?? []).filter((t) => t.key === key && t.effect === effect).map(formatTaint);
}

/** The toleration that lets a pod run on a node carrying this taint: an exact match on the value
 * when the taint has one, otherwise on the key alone. */
export function tolerationFor(t: Taint): Toleration {
  return t.value === ""
    ? { key: t.key, operator: "Exists", effect: t.effect }
    : { key: t.key, operator: "Equal", value: t.value, effect: t.effect };
}

/** True when an existing toleration already covers the taint: same key and effect, and either an
 * Exists operator or the same value. A toleration without an effect covers every effect. */
export function toleratesTaint(existing: readonly Toleration[], t: Taint): boolean {
  return existing.some(
    (e) =>
      e.key === t.key &&
      (e.effect === undefined || e.effect === "" || e.effect === t.effect) &&
      (e.operator === "Exists" || (e.value ?? "") === t.value),
  );
}

export function describeToleration(e: Toleration): string {
  const op = e.operator === "Exists" ? "" : `=${e.value ?? ""}`;
  return `${e.key ?? "(any key)"}${op}:${e.effect ?? "(any effect)"}`;
}
