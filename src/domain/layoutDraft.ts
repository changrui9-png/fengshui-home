import { uid } from "./ids";
import { ROOM_PRESETS, snap } from "./planEdit";
import { usageForName } from "./project";
import type {
  AdjacencyLink,
  Opening,
  PendingClaim,
  PendingRelation,
  Project,
  Room,
  WallSide,
} from "./types";

export type Cardinal = WallSide;

export interface DirectedRelation {
  fromName: string;
  toName: string;
  /** from 在 to 的这一侧。例如 from=厨房、to=客厅、direction=south 表示厨房在客厅南侧。 */
  direction: Cardinal;
  note: string;
  evidenceId: string;
}

export interface LayoutDraftResult {
  project: Project;
  placed: boolean;
  warnings: string[];
}

const DIR_WORD: Record<string, Cardinal> = {
  东: "east",
  南: "south",
  西: "west",
  北: "north",
};

const OPPOSITE: Record<Cardinal, Cardinal> = {
  east: "west",
  west: "east",
  south: "north",
  north: "south",
};

const GAP = 0.05;

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, "");
}

function sameRoom(a: string, b: string): boolean {
  const left = normalizeName(a);
  const right = normalizeName(b);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

function findRoom(rooms: Room[], name: string): Room | undefined {
  return rooms.find((room) => sameRoom(room.name, name));
}

function presetFor(name: string): { widthM: number; heightM: number; usage: Room["usage"] } {
  const exact = ROOM_PRESETS.find((item) => item.name === name);
  if (exact) return { widthM: exact.widthM, heightM: exact.heightM, usage: exact.usage };
  const usage = usageForName(name);
  const byUsage = ROOM_PRESETS.find((item) => item.usage === usage);
  return {
    widthM: byUsage?.widthM ?? 3,
    heightM: byUsage?.heightM ?? 2.8,
    usage,
  };
}

/** 从旁白或模型依据里读出「A 在 B 的某侧」。读不到就返回 null，不猜测。 */
export function directionFromNote(note: string): Cardinal | null {
  const text = note.trim();
  if (!text) return null;
  const patterns = [
    /在.{0,12}?的?(东|南|西|北)侧/,
    /(?:^|[，,。；;\s])(?:往|向)(东|南|西|北)(?:是|走进|进入|到)/,
    /的?(东|南|西|北)侧是/,
    /(东|南|西|北)边(?:是|有)/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1] && DIR_WORD[match[1]]) return DIR_WORD[match[1]];
  }
  return null;
}

export function parseDirectedRelations(pending: PendingRelation[]): { relations: DirectedRelation[]; skipped: string[] } {
  const relations: DirectedRelation[] = [];
  const skipped: string[] = [];
  for (const item of pending) {
    const structured = item.direction;
    const direction =
      structured === "east" || structured === "south" || structured === "west" || structured === "north"
        ? structured
        : directionFromNote(item.note);
    if (!direction) {
      skipped.push("相邻关系「" + item.fromName + " / " + item.toName + "」没有可读出的东西南北，未摆放。");
      continue;
    }
    if (!item.fromName || !item.toName) {
      skipped.push("一条相邻关系缺少房间名，未摆放。");
      continue;
    }
    relations.push({
      fromName: item.fromName,
      toName: item.toName,
      direction,
      note: item.note,
      evidenceId: item.evidenceId,
    });
  }
  return { relations, skipped };
}

function collectRoomNames(project: Project, relations: DirectedRelation[]): string[] {
  const names: string[] = [];
  const push = (name: string) => {
    const cleaned = normalizeName(name);
    if (!cleaned) return;
    if (names.some((item) => sameRoom(item, cleaned))) return;
    names.push(cleaned);
  };
  for (const room of project.rooms) push(room.name);
  for (const claim of project.pendingClaims) push(claim.roomName);
  for (const relation of relations) {
    push(relation.fromName);
    push(relation.toName);
  }
  for (const relation of project.pendingRelations) {
    push(relation.fromName);
    push(relation.toName);
  }
  return names;
}

function pickSeed(names: string[], claims: PendingClaim[]): string {
  const preferred = ["入户", "玄关", "客厅", "男主人房", "女主人房", "主卧"];
  for (const name of preferred) {
    const hit = names.find((item) => sameRoom(item, name));
    if (hit) return hit;
  }
  for (const claim of claims) {
    const hit = names.find((item) => sameRoom(item, claim.roomName));
    if (hit) return hit;
  }
  return names[0];
}

function placeRelative(anchor: Room, moving: { widthM: number; heightM: number }, direction: Cardinal): { x: number; y: number } {
  if (direction === "east") {
    return { x: snap(anchor.x + anchor.widthM + GAP), y: snap(anchor.y) };
  }
  if (direction === "west") {
    return { x: snap(anchor.x - moving.widthM - GAP), y: snap(anchor.y) };
  }
  if (direction === "north") {
    return { x: snap(anchor.x), y: snap(anchor.y + anchor.heightM + GAP) };
  }
  return { x: snap(anchor.x), y: snap(anchor.y - moving.heightM - GAP) };
}

function maybeDoor(note: string): boolean {
  return /门|走进|进入|连着|通向|通往/.test(note);
}

function maybeWindow(note: string): { wall: Cardinal | null } | null {
  if (!/窗/.test(note)) return null;
  const wallHit = note.match(/(东|南|西|北)(?:边|侧)?(?:的)?窗/);
  if (wallHit?.[1] && DIR_WORD[wallHit[1]]) return { wall: DIR_WORD[wallHit[1]] };
  return { wall: null };
}

function conflictKey(a: string, b: string): string {
  return [normalizeName(a), normalizeName(b)].sort().join("|");
}

/**
 * 根据已摘录的相邻关系和房间名，生成可编辑、尚未确认的示意户型草稿。
 * 不编造实测尺寸，不把未写明的朝向抄到其他房间。
 */
export function buildLayoutDraft(
  project: Project,
  options: { replaceExisting?: boolean; sourceLabel?: string } = {},
): LayoutDraftResult {
  const warnings: string[] = [];
  const sourceLabel = options.sourceLabel ?? "相邻关系";

  if (project.rooms.length > 0 && !options.replaceExisting) {
    return {
      project,
      placed: false,
      warnings: ["平面上已有房间。若要用证据覆盖成示意草稿，请明确选择重新生成。"],
    };
  }

  if (project.ownerConfirmation.topology && project.rooms.length > 0) {
    return {
      project,
      placed: false,
      warnings: ["你已确认房间拓扑。示意草稿不会覆盖已确认的平面。"],
    };
  }

  const parsed = parseDirectedRelations(project.pendingRelations);
  const relations = parsed.relations;
  warnings.push(...parsed.skipped);

  const names = collectRoomNames(project, relations);
  if (names.length === 0) {
    return {
      project,
      placed: false,
      warnings: ["没有可核对的房间名，无法生成示意草稿。"],
    };
  }

  if (names.length > 1 && relations.length === 0) {
    return {
      project,
      placed: false,
      warnings: ["有多个房间名，但没有带东西南北的相邻关系。不会把它们随便排在一起。", ...warnings],
    };
  }

  const rooms: Room[] = [];
  const openings: Opening[] = [];
  const links: AdjacencyLink[] = [];
  const placedDirection = new Map<string, Cardinal>();

  const ensureRoom = (name: string): Room => {
    const existing = findRoom(rooms, name);
    if (existing) return existing;
    const preset = presetFor(name);
    const room: Room = {
      id: uid("room"),
      name,
      usage: preset.usage,
      x: 0,
      y: 0,
      widthM: preset.widthM,
      heightM: preset.heightM,
      rotationDeg: 0,
    };
    rooms.push(room);
    return room;
  };

  if (relations.length === 0) {
    const only = pickSeed(names, project.pendingClaims);
    ensureRoom(only);
    for (const name of names) {
      if (!sameRoom(name, only)) warnings.push("房间「" + name + "」没有相对位置证据，未自动摆放。");
    }
  } else {
    const seed = pickSeed(names, project.pendingClaims);
    ensureRoom(seed);

    const queue = [seed];
    const seen = new Set<string>([normalizeName(seed)]);
    let guard = 0;
    while (queue.length > 0 && guard < 80) {
      guard += 1;
      const currentName = queue.shift()!;
      const current = findRoom(rooms, currentName);
      if (!current) continue;

      for (const relation of relations) {
        let movingName: string | null = null;
        let direction: Cardinal | null = null;

        if (sameRoom(relation.toName, current.name)) {
          movingName = relation.fromName;
          direction = relation.direction;
        } else if (sameRoom(relation.fromName, current.name)) {
          movingName = relation.toName;
          direction = OPPOSITE[relation.direction];
        } else {
          continue;
        }

        const key = conflictKey(relation.fromName, relation.toName);
        const previous = placedDirection.get(key);
        const fromRelativeToTo = relation.direction;
        if (previous && previous !== fromRelativeToTo) {
          warnings.push(
            "「" + relation.fromName + "」与「" + relation.toName + "」的相对方位互相矛盾，后一条未采用：" + relation.note,
          );
          continue;
        }
        placedDirection.set(key, fromRelativeToTo);

        if (findRoom(rooms, movingName)) continue;

        const preset = presetFor(movingName);
        const pos = placeRelative(current, preset, direction);
        const created: Room = {
          id: uid("room"),
          name: normalizeName(movingName),
          usage: preset.usage,
          x: pos.x,
          y: pos.y,
          widthM: preset.widthM,
          heightM: preset.heightM,
          rotationDeg: 0,
        };
        rooms.push(created);

        const host = findRoom(rooms, relation.toName) ?? current;
        if (maybeDoor(relation.note)) {
          openings.push({
            id: uid("door"),
            kind: "door",
            roomId: host.id,
            wall: sameRoom(host.name, relation.toName) ? relation.direction : OPPOSITE[relation.direction],
            offset: 0.5,
            widthM: 0.8,
            isMainEntry: host.usage === "entry" && /入户|大门|进门/.test(relation.note),
          });
        }

        links.push({
          id: uid("link"),
          fromRoomId: host.id,
          toRoomId: created.id,
          note: relation.note,
          continuousWalk: maybeDoor(relation.note) || /走进|进入|往/.test(relation.note),
          evidenceId: relation.evidenceId || "layout-draft",
        });

        const token = normalizeName(created.name);
        if (!seen.has(token)) {
          seen.add(token);
          queue.push(created.name);
        }
      }
    }

    for (const name of names) {
      if (!findRoom(rooms, name)) {
        warnings.push("房间「" + name + "」缺少连到已摆放房间的方位证据，未自动摆放。");
      }
    }
  }

  for (const relation of project.pendingRelations) {
    const windowHint = maybeWindow(relation.note);
    if (!windowHint) continue;
    const room = findRoom(rooms, relation.fromName) ?? findRoom(rooms, relation.toName);
    if (!room) continue;
    const wall = windowHint.wall ?? directionFromNote(relation.note);
    if (!wall) {
      warnings.push("提到了窗户，但没有写明在哪一面墙：「" + relation.note + "」");
      continue;
    }
    openings.push({
      id: uid("window"),
      kind: "window",
      roomId: room.id,
      wall,
      offset: 0.5,
      widthM: 1.2,
    });
  }

  for (const claim of project.pendingClaims) {
    const windowHint = maybeWindow(claim.reference);
    if (!windowHint) continue;
    const room = findRoom(rooms, claim.roomName);
    if (!room) continue;
    const wall = windowHint.wall;
    if (!wall) {
      warnings.push("「" + claim.roomName + "」的朝向已记下，窗户要等你指定落在哪面墙。");
      continue;
    }
    openings.push({
      id: uid("window"),
      kind: "window",
      roomId: room.id,
      wall,
      offset: 0.55,
      widthM: 1.2,
    });
  }

  for (const claim of project.pendingClaims) {
    if (!/入户|玄关|大门/.test(claim.roomName + claim.reference)) continue;
    if (!/门/.test(claim.reference)) continue;
    const room = findRoom(rooms, claim.roomName);
    if (!room) continue;
    if (openings.some((item) => item.roomId === room.id && item.isMainEntry)) continue;
    const stated = claim.reference.match(/(?:门)?朝(东|南|西|北)|(?:东|南|西|北)(?:边|侧)?门/);
    const wallWord = stated?.[1] ?? claim.reference.match(/(东|南|西|北)(?:边|侧)?门/)?.[1];
    const wall = wallWord && DIR_WORD[wallWord] ? DIR_WORD[wallWord] : null;
    if (!wall) {
      warnings.push("「" + claim.roomName + "」提到了入户门，但没有写明在哪一面墙，未自动画门。");
      continue;
    }
    openings.push({
      id: uid("door"),
      kind: "door",
      roomId: room.id,
      wall,
      offset: 0.5,
      widthM: 0.9,
      isMainEntry: true,
    });
  }

  const evidenceText =
    project.ai.analyzed === true
      ? "已根据模型假设与" + sourceLabel + "生成示意户型草稿。格子不是实测，拓扑、朝向和家具都尚未确认。"
      : "已根据" + sourceLabel + "生成示意户型草稿。这不是自动视频解读，也不是实测；除非你另外成功发送过分析，否则画面没有被模型看过。拓扑、朝向和家具都尚未确认。";

  const next: Project = {
    ...project,
    scaleMode: "schematic",
    scaleNote: "示意草稿：格子只表示相对位置，不是测量值。",
    frame: "unlinked",
    rooms,
    openings,
    furnishings: options.replaceExisting ? [] : project.furnishings,
    links: [...project.links, ...links],
    ownerConfirmation: { topology: false, orientation: false, furniture: false },
    evidence: [
      ...project.evidence,
      {
        id: uid("ev"),
        kind: project.ai.analyzed ? "ai-hypothesis" : "plan",
        example: project.example,
        text: evidenceText,
      },
    ],
  };

  return { project: next, placed: true, warnings };
}

/** 在摘录旁白或采纳模型假设后，若平面仍空且证据够，自动生成草稿。 */
export function maybeAutoLayoutDraft(project: Project, sourceLabel: string): LayoutDraftResult {
  if (project.rooms.length > 0) {
    return { project, placed: false, warnings: [] };
  }
  const hasDirection = project.pendingRelations.some(
    (item) =>
      item.direction === "east" ||
      item.direction === "south" ||
      item.direction === "west" ||
      item.direction === "north" ||
      directionFromNote(item.note) != null,
  );
  const uniqueClaims = new Set(project.pendingClaims.map((item) => normalizeName(item.roomName)));
  const singleNamed = project.pendingClaims.length > 0 && project.pendingRelations.length === 0 && uniqueClaims.size === 1;
  if (!hasDirection && !singleNamed) {
    return { project, placed: false, warnings: [] };
  }
  return buildLayoutDraft(project, { sourceLabel });
}
