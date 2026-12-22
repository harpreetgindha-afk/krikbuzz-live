import { afterEach, expect, it } from "vitest";
import { blocks, listBlocks } from "../server/moderation.ts";
import { fakeAi, noAi, startServer, stopServers, until } from "./helpers.ts";

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(stopServers);
const url = "/matches/demo/chat";

it("blocks abuse with the word list alone, and lets cricket talk through", () => {
  const abuse = ["you bitch", "FUUUCK off", "what a b1tch", "f.u.c.k you", "chutiya umpire", "teri maa ki", "bhenchod", "you are a d1ck", "kill yourself", "f u c k off", "you b 1 t c h"];
  const fine = ["Kill it, Arjun!", "They destroyed the bowling", "Gandhi would be proud", "Niger are playing too?",
    "What a shot!", "go diehard fans", "That was a terrible over", "class act from Dickwella", "absolutely brilliant"];
  expect(abuse.filter((text) => !listBlocks(text))).toEqual([]);
  expect(fine.filter((text) => listBlocks(text))).toEqual([]);
});

it("lets a message through only on a clear ALLOW from the AI", async () => {
  const verdict = (reply: string | null) => blocks(fakeAi(() => reply), "nice shot");
  expect(await verdict("ALLOW")).toBe(false);
  expect(await verdict("Allow.")).toBe(false);
  expect(await verdict("ALLOWED")).toBe(false);
  expect(await verdict("Blocked")).toBe(true);
  expect(await verdict("BLOCK")).toBe(true);
  expect(await verdict("I would allow it but BLOCK is safer")).toBe(true);
  expect(await verdict("Sure! Here is a poem")).toBe(true); // an unclear reply blocks
  expect(await verdict(null)).toBe(false); // the AI is down: the word list has already said yes
  expect(await blocks(fakeAi(() => "ALLOW"), "you bitch")).toBe(true); // the word list comes first
});

it("needs a login and a message of 1 to 280 characters", async () => {
  s = await startServer();
  const fan = await s.newFan();
  expect((await s.post(url, { text: "hello" })).status).toBe(401);
  for (const text of ["", "   ", "x".repeat(281), 42]) expect((await s.post(url, { text }, fan.token)).status).toBe(400);
});

it("saves a message and sends it to every fan, even on a plain connection", async () => {
  s = await startServer();
  const [asha, ravi] = [await s.newFan("Asha"), await s.newFan("Ravi")];
  const plain = await s.listen();

  const sent = await s.post(url, { text: "  What a <b>shot</b>!  " }, asha.token);
  expect(sent.status).toBe(201);
  const message = { type: "chat", id: expect.any(Number), matchId: "demo", userId: asha.id, name: "Asha", text: "What a <b>shot</b>!", at: expect.any(String) };
  expect(sent.body.message).toEqual(message);

  await until(() => plain.ofType("chat").length === 1);
  expect(plain.ofType("chat")[0]).toEqual(sent.body.message);

  await s.post(url, { text: "Agreed" }, ravi.token);
  const history = await s.get(url); // no login needed to read
  expect(history.body.messages.map((m: any) => `${m.name}: ${m.text}`)).toEqual(["Asha: What a <b>shot</b>!", "Ravi: Agreed"]);
});

it("allows 5 messages in 10 seconds and refuses the 6th", async () => {
  s = await startServer();
  const [fan, other] = [await s.newFan(), await s.newFan()];
  const statuses = [];
  for (let i = 1; i <= 7; i++) statuses.push((await s.post(url, { text: `message ${i}` }, fan.token)).status);
  expect(statuses).toEqual([201, 201, 201, 201, 201, 429, 429]);
  expect((await s.post(url, { text: "my first" }, other.token)).status).toBe(201); // the limit is per fan
});

it("answers 422 to abuse, and neither saves nor sends it", async () => {
  s = await startServer(fakeAi(({ user }) => (user.includes("idiot umpire") ? "BLOCK" : "ALLOW")));
  const fan = await s.newFan();
  const plain = await s.listen();
  expect((await s.post(url, { text: "you bhenchod" }, fan.token)).status).toBe(422); // the word list
  expect((await s.post(url, { text: "idiot umpire, I will find you" }, fan.token)).status).toBe(422); // the AI
  expect((await s.post(url, { text: "great catch" }, fan.token)).status).toBe(201);
  await until(() => plain.ofType("chat").length === 1);
  expect((await s.get(url)).body.messages.map((m: any) => m.text)).toEqual(["great catch"]);
});

it("counts the limit before asking the AI, so a flood cannot use up the AI budget", async () => {
  let asked = 0;
  s = await startServer(fakeAi(() => (asked++, "ALLOW")));
  const fan = await s.newFan();
  for (let i = 0; i < 9; i++) await s.post(url, { text: "spam" }, fan.token);
  expect(asked).toBe(5);
});

it("keeps chatting with the word list when the AI is down", async () => {
  s = await startServer(noAi);
  const fan = await s.newFan();
  expect((await s.post(url, { text: "come on Mumbai" }, fan.token)).status).toBe(201);
  expect((await s.post(url, { text: "madarchod" }, fan.token)).status).toBe(422);
});

it("refuses an abusive name at sign-up", async () => {
  s = await startServer();
  const made = await s.post("/auth/signup", { email: "x@example.com", password: "cricket-123", name: "Chutiya King" });
  expect(made.status).toBe(400);
});
