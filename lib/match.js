/** Sattolo shuffle: always a single cycle, so nobody receives their own gift. */
export function derange(ids) {
  if (!Array.isArray(ids) || ids.length < 2) {
    throw new Error("至少需要兩份禮物才能抽籤");
  }
  const a = [...ids];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  const assignment = new Map();
  for (let i = 0; i < a.length; i += 1) {
    const giver = a[i];
    const receiver = a[(i + 1) % a.length];
    assignment.set(receiver, giver);
  }
  for (const id of ids) {
    if (assignment.get(id) === id) {
      throw new Error("配對失敗：有人抽到自己的歌");
    }
  }
  return assignment;
}

export function isDerangement(assignment, ids) {
  if (assignment.size !== ids.length) return false;
  const givers = new Set();
  for (const id of ids) {
    const giver = assignment.get(id);
    if (!giver || giver === id) return false;
    givers.add(giver);
  }
  return givers.size === ids.length;
}
