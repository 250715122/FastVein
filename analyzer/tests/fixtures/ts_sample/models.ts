/** 数据模型:覆盖 类/继承/方法 场景。 */

export class Base {
  save(): string {
    return "saved";
  }
}

export class User extends Base {
  constructor(public name: string) {
    super();
  }

  greet(): string {
    return `hi ${this.name}`;
  }

  persist(): string {
    return this.save();
  }
}
