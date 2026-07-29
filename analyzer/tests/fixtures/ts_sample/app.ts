/** Express 风格路由:覆盖 http 入口识别场景。 */

import { createUser, notify } from "./service";

declare const express: () => {
  get(path: string, handler: (...args: unknown[]) => unknown): void;
  post(path: string, handler: (...args: unknown[]) => unknown): void;
};

const app = express();

export function listUsers(): string {
  return notify(createUser("bob"));
}

app.get("/users", listUsers);
app.post("/users", () => createUser("new"));
