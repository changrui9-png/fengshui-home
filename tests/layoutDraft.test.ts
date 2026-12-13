import { describe, expect, it } from "vitest";
import { buildLayoutDraft, directionFromNote } from "../src/domain/layoutDraft";
import { applyNarration, createProject } from "../src/domain/project";
import { acceptHypotheses, applyHypotheses } from "../src/server/hypotheses";

describe("示意户型草稿", () => {
  it("从东西南北相邻关系摆出可编辑房间，并标明未确认", () => {
    const project = applyNarration(
      createProject(),
      "从入户进来，门朝北。往南走进客厅。客厅东侧是主卧。厨房在客厅的南侧。",
    );
    expect(project.rooms.length).toBeGreaterThanOrEqual(3);
    expect(project.rooms.some((room) => room.name === "入户" || room.name === "客厅")).toBe(true);
    expect(project.rooms.some((room) => room.name === "主卧")).toBe(true);
    expect(project.rooms.some((room) => room.name === "厨房")).toBe(true);
    expect(project.scaleMode).toBe("schematic");
    expect(project.ownerConfirmation.topology).toBe(false);
    expect(project.ownerConfirmation.orientation).toBe(false);
    expect(project.ai.analyzed).toBe(false);
  });

  it("没有方位证据时不把多个房间名随便排在一起", () => {
    const base = createProject();
    base.pendingRelations = [
      {
        id: "rel1",
        fromName: "书房",
        toName: "客厅",
        note: "书房挨着客厅",
        evidenceId: "ev",
        direction: null,
      },
    ];
    base.pendingClaims = [
      { id: "c1", roomName: "书房", azimuthDeg: 180, reference: "书房朝南", evidenceId: "ev" },
      { id: "c2", roomName: "客厅", azimuthDeg: 90, reference: "客厅朝东", evidenceId: "ev" },
    ];
    const result = buildLayoutDraft(base);
    expect(result.placed).toBe(false);
    expect(result.warnings.join("")).toContain("不会把它们随便排在一起");
  });

  it("已确认拓扑时不会覆盖平面", () => {
    const base = createProject();
    base.rooms = [{ id: "r1", name: "客厅", usage: "living", x: 0, y: 0, widthM: 4, heightM: 3, rotationDeg: 0 }];
    base.ownerConfirmation.topology = true;
    base.pendingRelations = [
      {
        id: "rel1",
        fromName: "厨房",
        toName: "客厅",
        note: "厨房在客厅的南侧",
        evidenceId: "ev",
        direction: "south",
      },
    ];
    const result = buildLayoutDraft(base, { replaceExisting: true });
    expect(result.placed).toBe(false);
    expect(result.warnings.join("")).toContain("已确认房间拓扑");
  });

  it("矛盾方位不会折中", () => {
    const base = createProject();
    base.pendingRelations = [
      {
        id: "a",
        fromName: "厨房",
        toName: "客厅",
        note: "厨房在客厅的南侧",
        evidenceId: "ev",
        direction: "south",
      },
      {
        id: "b",
        fromName: "厨房",
        toName: "客厅",
        note: "厨房在客厅的北侧",
        evidenceId: "ev",
        direction: "north",
      },
    ];
    const result = buildLayoutDraft(base);
    expect(result.placed).toBe(true);
    expect(result.project.rooms.filter((room) => room.name === "厨房")).toHaveLength(1);
    expect(result.warnings.join("")).toContain("互相矛盾");
  });

  it("directionFromNote 读得出才返回", () => {
    expect(directionFromNote("厨房在客厅的东侧")).toBe("east");
    expect(directionFromNote("书房挨着客厅")).toBeNull();
  });

  it("模型假设带 relativeDirection 时也会落成草稿，且仍是待确认", () => {
    const { accepted } = acceptHypotheses(
      "客厅东侧是主卧。主卧朝南。",
      "",
      {
        rooms: [{ name: "主卧", evidenceQuote: "主卧朝南", azimuthDeg: 180 }],
        relations: [
          {
            fromName: "主卧",
            toName: "客厅",
            evidenceQuote: "客厅东侧是主卧",
            relativeDirection: "east",
          },
        ],
        furnishings: [],
        uncertainties: [],
      },
      false,
    );
    const project = applyHypotheses(createProject(), accepted, { provider: "openai", destinationHost: "api.openai.com" });
    expect(project.ai.analyzed).toBe(true);
    expect(project.rooms.map((room) => room.name).sort()).toEqual(["主卧", "客厅"]);
    expect(project.ownerConfirmation.topology).toBe(false);
    expect(project.evidence.some((item) => item.text.includes("尚未确认"))).toBe(true);
  });
});
