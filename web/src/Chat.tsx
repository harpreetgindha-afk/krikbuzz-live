// Fan chat. Messages arrive on the same WebSocket as the balls.
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ChatMessage } from "../../server/chat.ts";
import { LoginPrompt, type Account } from "./Account.tsx";

export function Chat({ matchId, messages, account }: { matchId: string; messages: ChatMessage[]; account: Account }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const end = useRef<HTMLLIElement>(null);

  // Keep the newest message in view. The braces matter: an effect must return nothing (or a clean-up
  // function), and in new browsers scrollIntoView returns a promise.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [messages.at(-1)?.id]); // the newest message's id, not the count: the list stops growing at 100

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return;
    setSending(true);
    setError("");
    try {
      await account.call(`/matches/${matchId}/chat`, { text });
      setText(""); // the message itself comes back on the WebSocket, like everyone else's
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <h2>Fan chat</h2>
      {messages.length === 0 && <p className="notice">No messages yet. Say hello!</p>}
      {/* React shows text as plain text, so a message can never run as code on someone's phone. */}
      <div className="chat" role="log" aria-label="Chat messages">
        <ol>
        {messages.map((m) => (
          <li key={m.id} className={m.userId === account.session?.user.id ? "mine" : undefined}>
            <b>{m.name}</b> <time dateTime={m.at}>{new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
            <p>{m.text}</p>
          </li>
        ))}
          <li ref={end} aria-hidden="true" />
        </ol>
      </div>
      {account.session ? (
        <form className="row" onSubmit={send}>
          <label className="sr-only" htmlFor="chat-text">Your message</label>
          <input id="chat-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={280}
            placeholder="Say something about the match" autoComplete="off" />
          <button disabled={sending || !text.trim()}>Send</button>
        </form>
      ) : (
        <LoginPrompt account={account} to="to chat" />
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}
