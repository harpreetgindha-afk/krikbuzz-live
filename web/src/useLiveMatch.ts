// Keeps the page in step with the match, including after the network drops.
// Everything that arrives on the WebSocket is kept here: balls, chat, leaderboard, innings summary.
import { useEffect, useState } from "react";
import type { ChatMessage } from "../../server/chat.ts";
import type { BallMessage } from "../../server/store.ts";
import type { Summary } from "../../server/summary.ts";
import { api } from "./api.ts";

export type Status = "loading" | "live" | "reconnecting" | "error";
export interface LeaderboardRow {
  rank: number;
  userId: number;
  name: string;
  points: number;
}
const BALLS_KEPT = 40;
const CHAT_KEPT = 100;
const SILENT_TOO_LONG_MS = 8000; // a ball comes every 2 seconds, so 8 seconds of silence means the line is dead

export function useLiveMatch(matchId: string) {
  const [balls, setBalls] = useState<BallMessage[]>([]); // newest first
  const [chat, setChat] = useState<ChatMessage[]>([]); // oldest first
  const [leaderboard, setLeaderboard] = useState<LeaderboardRow[] | null>(null); // null = not loaded yet
  const [summary, setSummary] = useState<Summary | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [attempt, setAttempt] = useState(0); // changes when the fan presses "Try again"

  const refreshLeaderboard = () =>
    void api(`/matches/${matchId}/leaderboard`).then((body) => setLeaderboard(body.leaderboard)).catch(() => {});

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | undefined;
    let timer: number | undefined;
    let failures = 0;
    let lastSeq = 0; // the newest ball we have; this is what we send when reconnecting
    let busy = false; // true from the start of connect() until its socket closes, so there is only ever one socket
    let lastHeardAt = Date.now();

    function retryLater() {
      if (stopped) return;
      setStatus(failures >= 3 ? "error" : "reconnecting");
      // Wait longer after each failure, plus a random bit so fans do not all return together.
      const wait = Math.min(10_000, 500 * 2 ** failures++) + Math.random() * 500;
      timer = window.setTimeout(connect, wait);
    }

    /** Things that do not arrive ball by ball. Loaded after every (re)connect, so nothing is missed while away. */
    function loadTheRest() {
      refreshLeaderboard();
      void api(`/matches/${matchId}/scorecard`).then((body) => setSummary(body.summaries.at(-1) ?? null)).catch(() => {});
      void api(`/matches/${matchId}/chat`)
        .then(({ messages }: { messages: ChatMessage[] }) => {
          const newest = messages.at(-1)?.id ?? 0;
          setChat((old) => [...messages, ...old.filter((m) => m.id > newest)]); // keep any that arrived meanwhile
        })
        .catch(() => {});
    }

    async function connect() {
      if (busy || stopped) return;
      busy = true;
      try {
        const match = await api(`/matches/${matchId}`);
        if (stopped) return;
        // First visit: start a little back, so the feed is not empty.
        // If the server's numbers went backwards (its database was reset), start fresh too.
        if (lastSeq === 0 || match.lastSeq < lastSeq) {
          lastSeq = Math.max(0, match.lastSeq - BALLS_KEPT);
          setBalls([]);
        }
      } catch {
        busy = false;
        return retryLater();
      }

      const scheme = location.protocol === "https:" ? "wss" : "ws";
      lastHeardAt = Date.now(); // the 8-second watchdog below also covers a connection that never opens
      socket = new WebSocket(`${scheme}://${location.host}/ws?matchId=${matchId}&since=${lastSeq}&extras=1`);
      socket.onopen = () => {
        lastHeardAt = Date.now();
        loadTheRest();
      };
      socket.onmessage = (event) => {
        // "Live" means balls are arriving, not just that a connection opened.
        lastHeardAt = Date.now();
        failures = 0;
        setStatus("live");
        const message = JSON.parse(event.data);
        if (message.type === "ball") {
          if (message.seq <= lastSeq) return; // we already have this ball
          lastSeq = message.seq;
          setBalls((old) => [message, ...old].slice(0, BALLS_KEPT));
        } else if (message.type === "commentary") {
          // The AI wrote a better line for a ball we are already showing.
          setBalls((old) => old.map((b) => (b.seq === message.seq ? { ...b, commentary: message.commentary, commentaryBy: message.commentaryBy } : b)));
        } else if (message.type === "chat") {
          // Sorted by id, because two messages sent in the same moment can arrive the wrong way round.
          setChat((old) => (old.some((m) => m.id === message.id) ? old : [...old, message].sort((a, b) => a.id - b.id).slice(-CHAT_KEPT)));
        } else if (message.type === "leaderboard") {
          setLeaderboard(message.leaderboard);
        } else if (message.type === "summary") {
          setSummary(message);
        }
      };
      socket.onclose = () => {
        busy = false;
        retryLater();
      };
    }

    /** Give up on a socket that has gone quiet or never opened. A phone that loses signal often never says "closed". */
    function drop() {
      if (!socket || socket.readyState > WebSocket.OPEN) return; // already closing or closed
      socket.onclose = null;
      socket.close();
      busy = false;
      retryLater();
    }
    const watchdog = window.setInterval(() => {
      if (Date.now() - lastHeardAt > SILENT_TOO_LONG_MS) drop();
    }, 2000);

    // When the phone gets its network back, do not wait for the timer.
    const backOnline = () => {
      if (busy) return;
      window.clearTimeout(timer);
      failures = 0;
      void connect();
    };
    window.addEventListener("online", backOnline);
    window.addEventListener("offline", drop);

    setStatus("loading");
    void connect();

    return () => {
      stopped = true;
      window.removeEventListener("online", backOnline);
      window.removeEventListener("offline", drop);
      window.clearInterval(watchdog);
      window.clearTimeout(timer);
      socket?.close();
    };
  }, [matchId, attempt]);

  return { balls, chat, leaderboard, refreshLeaderboard, summary, status, retry: () => setAttempt((n) => n + 1) };
}
