/** 业务服务:覆盖 import/调用/new 场景。 */

import { User } from "./models";

export function createUser(name: string): User {
  const u = new User(name);
  u.greet();
  return u;
}

export const notify = (user: User): string => {
  return user.greet();
};
