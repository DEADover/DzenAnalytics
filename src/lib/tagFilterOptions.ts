import { isHashCategory } from "./operationTags";
import type { ZenTag } from "./zenmoney";

const separator = " / ";
const compare = (a: string, b: string) => a.localeCompare(b, "ru");

export const isNestedTag = (key: string) => key.includes(separator);
export const nestedTagLabel = (key: string) => key.slice(key.indexOf(separator) + separator.length);

/** Строки для MultiSelect: родитель, сразу за ним все его подкатегории. */
export function tagFilterTree(keys: Iterable<string>, directory: readonly ZenTag[] | undefined): string[] {
  const options = new Set(keys);
  if (directory) {
    const byId = new Map(directory.map((tag) => [tag.id, tag] as const));
    for (const tag of directory) {
      const parent = tag.parent ? byId.get(tag.parent) : undefined;
      if (tag.archive || parent?.archive) continue;
      const key = parent ? `${parent.title}${separator}${tag.title}` : tag.title;
      if (isHashCategory(key)) options.add(key);
    }
  }

  const branches = new Map<string, string[]>();
  for (const key of options) {
    const separatorAt = key.indexOf(separator);
    const root = separatorAt === -1 ? key : key.slice(0, separatorAt);
    let children = branches.get(root);
    if (!children) branches.set(root, (children = []));
    if (key !== root) children.push(key);
  }
  return [...branches]
    .sort(([a], [b]) => compare(a, b))
    .flatMap(([root, children]) => [root, ...children.sort(compare)]);
}
