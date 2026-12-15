// Unit tests for domain/kube/taint.ts — the one spelling of a taint shared by the node and the
// workload tools.
import { describe, expect, it } from "vitest";
import { describeToleration, formatTaint, parseTaint, taintsMatching, taintsOfNodeJson, tolerationFor, toleratesTaint } from "../../lib/domain/kube/taint.ts";

describe("domain/kube/taint: parseTaint", () => {
  it.each([
    ["dedicated=gpu:NoSchedule", { key: "dedicated", value: "gpu", effect: "NoSchedule" }],
    ["spot:PreferNoSchedule", { key: "spot", value: "", effect: "PreferNoSchedule" }],
    ["example.com/team=a-b:NoExecute", { key: "example.com/team", value: "a-b", effect: "NoExecute" }],
  ])("reads %s", (text, taint) => {
    expect(parseTaint(text)).toEqual(taint);
  });

  it.each(["", "nokey", ":NoSchedule", "k=v:Bogus", "k=v", "-bad:NoSchedule", "k=-v:NoSchedule", "k=:NoSchedule", "k v:NoSchedule"])(
    "refuses %j",
    (text) => {
      expect(() => parseTaint(text)).toThrow();
    },
  );

  it("formats back to the same spelling", () => {
    for (const text of ["dedicated=gpu:NoSchedule", "spot:PreferNoSchedule"]) expect(formatTaint(parseTaint(text))).toBe(text);
  });
});

describe("domain/kube/taint: node and toleration helpers", () => {
  it("lists the taints of a node in the shared spelling, none when it has none", () => {
    const node = JSON.stringify({ spec: { taints: [{ key: "dedicated", value: "gpu", effect: "NoSchedule" }, { key: "spot", effect: "NoExecute" }] } });
    expect(taintsOfNodeJson(node)).toEqual(["dedicated=gpu:NoSchedule", "spot:NoExecute"]);
    expect(taintsOfNodeJson("{}")).toEqual([]);
    // Removal matches on the raw key and effect, so an odd taint elsewhere on the node cannot get in the way.
    const odd = JSON.stringify({ spec: { taints: [{ key: "dedicated", value: "gpu", effect: "NoSchedule" }, { key: "dedicated", value: "cpu", effect: "NoSchedule" }, { key: "we ird/key", effect: "NoExecute" }] } });
    expect(taintsMatching(odd, "dedicated", "NoSchedule")).toEqual(["dedicated=gpu:NoSchedule", "dedicated=cpu:NoSchedule"]);
    expect(taintsMatching(odd, "dedicated", "NoExecute")).toEqual([]);
  });

  it("builds an Equal toleration for a valued taint and an Exists one for a bare key", () => {
    expect(tolerationFor(parseTaint("dedicated=gpu:NoSchedule"))).toEqual({ key: "dedicated", operator: "Equal", value: "gpu", effect: "NoSchedule" });
    expect(tolerationFor(parseTaint("spot:NoExecute"))).toEqual({ key: "spot", operator: "Exists", effect: "NoExecute" });
  });

  it("recognises a toleration that already covers the taint", () => {
    const t = parseTaint("dedicated=gpu:NoSchedule");
    expect(toleratesTaint([{ key: "dedicated", operator: "Equal", value: "gpu", effect: "NoSchedule" }], t)).toBe(true);
    expect(toleratesTaint([{ key: "dedicated", operator: "Exists" }], t)).toBe(true);
    expect(toleratesTaint([{ key: "dedicated", operator: "Equal", value: "cpu", effect: "NoSchedule" }], t)).toBe(false);
    expect(toleratesTaint([{ key: "dedicated", operator: "Equal", value: "gpu", effect: "NoExecute" }], t)).toBe(false);
    expect(toleratesTaint([], t)).toBe(false);
  });

  it("describes a toleration in the same spelling", () => {
    expect(describeToleration({ key: "dedicated", operator: "Equal", value: "gpu", effect: "NoSchedule" })).toBe("dedicated=gpu:NoSchedule");
    expect(describeToleration({ key: "spot", operator: "Exists", effect: "NoExecute" })).toBe("spot:NoExecute");
  });
});
