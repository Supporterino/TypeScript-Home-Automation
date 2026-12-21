import { randomUUID } from "node:crypto";
import type { Room, RoomMember, RoomWithMembers } from "@ts-ha/shared";
import type { Logger } from "pino";
import type { AggregateDeviceSource } from "./device-sources/aggregate.js";
import type { DeviceDescriptor } from "./device-sources/device-source.js";
import { INTERNAL_STATE_PREFIX, type StateManager } from "./state/state-manager.js";

export type { Room, RoomMember, RoomWithMembers } from "@ts-ha/shared";

/**
 * Reserved-namespace prefix for room definitions keyed by room id; not publicly
 * writable — writes go through `setInternal`/`deleteInternal`.
 */
export const ROOM_PREFIX = `${INTERNAL_STATE_PREFIX}room:`;

/**
 * Reserved-namespace prefix for device room assignments keyed by qualified id;
 * the value is the room id, not publicly writable.
 */
export const ROOM_ASSIGNMENT_PREFIX = `${INTERNAL_STATE_PREFIX}room-assignment:`;

/** Returns the reserved state key storing `id`'s room definition. */
export function roomKey(id: string): string {
  return `${ROOM_PREFIX}${id}`;
}

/** Returns the reserved state key storing `qualifiedId`'s room assignment. */
export function roomAssignmentKey(qualifiedId: string): string {
  return `${ROOM_ASSIGNMENT_PREFIX}${qualifiedId}`;
}

export type CreateRoomResult =
  | { status: "ok"; room: Room }
  | { status: "duplicate_name"; message: string };

export type RenameRoomResult =
  | { status: "ok"; room: Room }
  | { status: "not_found" }
  | { status: "duplicate_name"; message: string };

export type DeleteRoomResult = "ok" | "not_found";

export type AssignDeviceResult = "ok" | "room_not_found";

/**
 * User-defined rooms grouping devices across sources; definitions and assignments live
 * in the reserved internal namespace, not publicly writable.
 */
export class RoomManager {
  constructor(
    private readonly stateManager: StateManager,
    private readonly devices: AggregateDeviceSource,
    private readonly logger: Logger,
  ) {}

  /** Create a room; returns `duplicate_name` if the name exists. */
  createRoom(name: string): CreateRoomResult {
    if (this.findByName(name, null)) {
      return { status: "duplicate_name", message: `A room named "${name}" already exists` };
    }
    const room: Room = { id: randomUUID(), name };
    this.stateManager.setInternal(roomKey(room.id), room);
    this.logger.info({ roomId: room.id, name }, "Room created");
    return { status: "ok", room };
  }

  /** Rename a room, preserving members; returns `not_found` or `duplicate_name`. */
  renameRoom(id: string, name: string): RenameRoomResult {
    const existing = this.getRoom(id);
    if (!existing) return { status: "not_found" };
    if (this.findByName(name, id)) {
      return { status: "duplicate_name", message: `A room named "${name}" already exists` };
    }
    const room: Room = { id, name };
    this.stateManager.setInternal(roomKey(id), room);
    this.logger.info({ roomId: id, name }, "Room renamed");
    return { status: "ok", room };
  }

  /** Delete a room, clearing all member assignments pointing at it. */
  deleteRoom(id: string): DeleteRoomResult {
    if (!this.getRoom(id)) return "not_found";
    this.stateManager.deleteInternal(roomKey(id));
    for (const [qualifiedId, roomId] of this.allAssignments()) {
      if (roomId === id) {
        this.stateManager.deleteInternal(roomAssignmentKey(qualifiedId));
      }
    }
    this.logger.info({ roomId: id }, "Room deleted");
    return "ok";
  }

  /**
   * Assign a device to a room as one atomic `setInternal` write;
   * assigning to its current room is idempotent.
   */
  assignDevice(qualifiedId: string, roomId: string): AssignDeviceResult {
    if (!this.getRoom(roomId)) return "room_not_found";
    this.stateManager.setInternal(roomAssignmentKey(qualifiedId), roomId);
    return "ok";
  }

  /** Clear a device's room assignment, if any. Idempotent. */
  unassignDevice(qualifiedId: string): void {
    this.stateManager.deleteInternal(roomAssignmentKey(qualifiedId));
  }

  /** The room a device belongs to, or `null` if unassigned or its room was deleted. */
  getRoomForDevice(qualifiedId: string): Room | null {
    const roomId = this.stateManager.get<string>(roomAssignmentKey(qualifiedId));
    if (!roomId) return null;
    return this.getRoom(roomId);
  }

  /** Every room, with its current membership including unavailable members. */
  listRooms(): RoomWithMembers[] {
    const rooms = this.allRooms();
    const membersByRoom = new Map<string, RoomMember[]>();
    for (const room of rooms) membersByRoom.set(room.id, []);

    for (const [qualifiedId, roomId] of this.allAssignments()) {
      const members = membersByRoom.get(roomId);
      // An assignment referencing a deleted room must not break the read.
      if (!members) continue;
      members.push(this.toMember(qualifiedId));
    }

    return rooms.map((room) => ({ ...room, members: membersByRoom.get(room.id) ?? [] }));
  }

  /** A single room by id, or `null` if unknown. */
  getRoom(id: string): Room | null {
    return this.stateManager.get<Room>(roomKey(id)) ?? null;
  }

  /** Present unassigned devices; unassigned absent devices cannot be listed. */
  getUnassignedDevices(): DeviceDescriptor[] {
    const assigned = new Set(this.allAssignments().map(([qualifiedId]) => qualifiedId));
    return this.devices.list().filter((device) => !assigned.has(device.qualifiedId));
  }

  private toMember(qualifiedId: string): RoomMember {
    const device = this.devices.get(qualifiedId) ?? null;
    return { qualifiedId, available: device !== null, device };
  }

  private allRooms(): Room[] {
    const rooms: Room[] = [];
    for (const key of this.stateManager.keysInternal(ROOM_PREFIX)) {
      const room = this.stateManager.get<Room>(key);
      if (room) rooms.push(room);
    }
    return rooms;
  }

  private allAssignments(): Array<[qualifiedId: string, roomId: string]> {
    const assignments: Array<[string, string]> = [];
    for (const key of this.stateManager.keysInternal(ROOM_ASSIGNMENT_PREFIX)) {
      const roomId = this.stateManager.get<string>(key);
      if (!roomId) continue;
      assignments.push([key.slice(ROOM_ASSIGNMENT_PREFIX.length), roomId]);
    }
    return assignments;
  }

  private findByName(name: string, excludingId: string | null): Room | undefined {
    return this.allRooms().find((room) => room.name === name && room.id !== excludingId);
  }
}
