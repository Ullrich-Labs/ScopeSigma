import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createConnection } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { expectBrowserPortFree, stopBrowserServer } from "../../tests/e2e/standalone-server";

vi.mock("node:net", () => ({ createConnection: vi.fn() }));

afterEach(() => vi.useRealTimers());

it("names the host and port when the socket never connects", async () => {
  const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  vi.mocked(createConnection).mockReturnValue(socket as unknown as ReturnType<typeof createConnection>);

  await expect(expectBrowserPortFree(3110)).rejects.toThrow("127.0.0.1:3110");
  expect(socket.destroy).toHaveBeenCalledOnce();
});

it("rejects with the PID within ten seconds when the child never exits", async () => {
  vi.useFakeTimers();
  const child = Object.assign(new EventEmitter(), {
    pid: 382,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
  });
  const result = vi.fn();
  void stopBrowserServer(child as unknown as ChildProcess).then(
    () => result("resolved"),
    (error: Error) => result(error.message),
  );

  await vi.advanceTimersByTimeAsync(5_000);
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(result).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(result).toHaveBeenCalledWith(expect.stringContaining("382"));
  expect(child.listenerCount("exit")).toBe(0);
});
