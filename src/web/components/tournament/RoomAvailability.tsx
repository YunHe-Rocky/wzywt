"use client";

import { useEffect, useState } from "react";
import { isTournamentRegistrationWindowOpen, TOURNAMENT_CAPACITY } from "@/features/tournaments/model";

interface Room {
  status: string;
  deadline: string;
  _count: { players: number };
}

const partySizes = [0, 1, 2, 3, 4, 5];
const partyStorageKey = "wzywt:lobby:party-size";

export function roomState(room: Room, now: number): "open" | "closed" | "full" | "finished" | "split" {
  if (room.status === "completed") return "split";
  if (room.status === "finished") return "finished";
  if (room._count.players >= TOURNAMENT_CAPACITY) return "full";
  return isTournamentRegistrationWindowOpen(room.status, room.deadline, now) ? "open" : "closed";
}

export function useRoomAvailability(rooms: Room[], personal?: Room[]) {
  const [partySize, setPartySize] = useState(0);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    try {
      const saved = Number(sessionStorage.getItem(partyStorageKey));
      if (partySizes.includes(saved)) setPartySize(saved);
    } catch { /* Private browsing may disable storage. */ }
  }, []);

  function chooseParty(size: number) {
    setPartySize(size);
    try { sessionStorage.setItem(partyStorageKey, String(size)); } catch { /* Keep the in-memory selection. */ }
  }

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      const time = Date.now();
      setNow(time);
      let nextDeadline = Infinity;
      for (const room of personal ? rooms.concat(personal) : rooms) {
        if (roomState(room, time) === "open") nextDeadline = Math.min(nextDeadline, Date.parse(room.deadline));
      }
      if (Number.isFinite(nextDeadline)) timer = setTimeout(update, Math.min(nextDeadline - time + 1, 2_147_483_647));
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", update); };
  }, [rooms, personal]);
  return { now, partySize, chooseParty };
}

export function PartyFilter({ partySize, onChange }: { partySize: number; onChange: (size: number) => void }) {
  return <div className="lobby-party-filter">
    <p id="lobby-party-label">同行人数 <small>含自己</small></p>
    <div role="radiogroup" aria-labelledby="lobby-party-label" className="lobby-party-options">
      {partySizes.map(size => <label key={size}>
        <input type="radio" name="lobby-party" checked={partySize === size} onChange={() => onChange(size)} />
        <span>{size ? `${size} 人` : "不限"}</span>
      </label>)}
    </div>
  </div>;
}
