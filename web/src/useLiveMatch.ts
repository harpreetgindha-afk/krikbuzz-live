// Keeps the page in step with the match, including after the network drops.
import { useEffect, useState } from "react";
import type { BallMessage } from "../../server/store.ts";

export type Status = "loading" | "live" | "reconnecting" | "error";
const HISTORY = 40;

export function useLiveMatch(matchId: string) {
  const [balls, setBalls] = useState<BallMessage[]>([]); // newest first
  const [status, setStatus] = useState<Status>("loading");
  const [attempt, setAttempt] = useState(0); // changes when the fan presses "Try again"

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | undefined;
    let timer: number | undefined;
    let failures = 0;
    let lastSeq = 0; // the newest ball we have; this is what we send when reconnecting

    function connect() {
      const scheme = location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${scheme}://${location.host}/ws?matchId=${matchId}&since=${lastSeq}`);
      socket.onopen = () => {
        failures = 0;
        setStatus("live");
      };
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.type !== "ball" || message.seq <= lastSeq) return;
        lastSeq = message.seq;
        setBalls((old) => [message, ...old].slice(0, HISTORY));
      };
      socket.onclose = () => {
        if (stopped) return;
        setStatus("reconnecting");
        // Wait longer after each failure, plus a random bit so fans do not all return together.
        const wait = Math.min(10_000, 500 * 2 ** failures++) + Math.random() * 500;
        timer = window.setTimeout(connect, wait);
      };
    }

    setStatus("loading");
    fetch(`/api/matches/${matchId}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("match not available"))))
      .then((match) => {
        if (stopped) return;
        lastSeq = Math.max(0, match.lastSeq - HISTORY);
        connect();
      })
      .catch(() => !stopped && setStatus("error"));

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      socket?.close();
    };
  }, [matchId, attempt]);

  return { balls, status, retry: () => setAttempt((n) => n + 1) };
}
