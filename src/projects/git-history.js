// Git history and the playable tree have different ordering constraints.
// Each linked commit is represented by its version card(s), never a second row.
// Respect Git order even for commits with identical or skewed timestamps.
export function versionHistory(tree, commits = []) {
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));
  const anchors = new Map();
  const cards = tree.map((row, index) => {
    const hash = row.v.gitCommit;
    const commit = hash ? byHash.get(hash) || { hash } : null;
    if (commit) anchors.set(commit.hash, index);
    return { ...row, commit };
  });

  const rows = [];
  let next = 0;
  for (const commit of byHash.values()) {
    const end = anchors.get(commit.hash);
    if (end !== undefined) {
      while (next <= end) rows.push(cards[next++]);
      continue;
    }
    // Only use dates for old/imported cards with no anchor in this branch.
    while (
      next < cards.length &&
      !byHash.has(cards[next].commit?.hash) &&
      Date.parse(cards[next].v.at) <= Date.parse(commit.at)
    )
      rows.push(cards[next++]);
    rows.push({ commit });
  }
  return rows.concat(cards.slice(next));
}
