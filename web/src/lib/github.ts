// GitHub sync: OAuth login, list repos, read/write files, commits, issues.
// If the user has no OAuth token, a fine-grained PAT can be saved in Settings instead.

import { getSetting, setSetting } from "./store";

const API = "https://api.github.com";
const UA = "chromed-web";

export interface GhToken {
  accessToken: string;
  login: string;
  avatar?: string;
  kind: "oauth" | "pat";
}

export async function getToken(): Promise<GhToken | null> {
  const t = await getSetting<GhToken | null>("github", null);
  if (t?.accessToken) return t;
  if (process.env.GITHUB_TOKEN) return { accessToken: process.env.GITHUB_TOKEN, login: "env", kind: "pat" };
  return null;
}

export async function setToken(t: GhToken | null) {
  await setSetting("github", t);
}

export function oauthUrl(state: string, redirectUri: string) {
  const id = process.env.GITHUB_CLIENT_ID;
  if (!id) return null;
  const q = new URLSearchParams({
    client_id: id,
    redirect_uri: redirectUri,
    scope: "repo read:user",
    state,
  });
  return `https://github.com/login/oauth/authorize?${q}`;
}

export async function exchangeCode(code: string, redirectUri: string): Promise<GhToken> {
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.GITHUB_CLIENT_ID,
      client_secret: process.env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: redirectUri,
    }),
  });
  const data: any = await res.json();
  if (!data.access_token) throw new Error(data.error_description || data.error || "github token exchange failed");
  const user = await gh<any>("/user", data.access_token);
  return { accessToken: data.access_token, login: user.login, avatar: user.avatar_url, kind: "oauth" };
}

export async function gh<T = any>(pathname: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(API + pathname, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": UA,
      authorization: `Bearer ${token}`,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text.slice(0, 200) };
  }
  if (!res.ok) throw new Error(`github ${res.status}: ${data?.message || text.slice(0, 160)}`);
  return data as T;
}

export interface Repo {
  full_name: string;
  private: boolean;
  description: string | null;
  default_branch: string;
  language: string | null;
  updated_at: string;
  stargazers_count: number;
  pushed_at?: string;
}

export async function myRepos(token: string): Promise<Repo[]> {
  const [own, collab] = await Promise.all([
    gh<Repo[]>("/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member", token),
    Promise.resolve([] as Repo[]),
  ]);
  const all = [...own, ...collab];
  const seen = new Set<string>();
  return all.filter((r) => (seen.has(r.full_name) ? false : (seen.add(r.full_name), true)));
}

export function parseRepo(s: string) {
  const m = String(s || "").trim().match(/^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  if (!m) throw new Error("repo must look like owner/name");
  return { owner: m[1], repo: m[2] };
}

export async function repoTree(repo: string, branch: string, token: string) {
  const { owner, repo: name } = parseRepo(repo);
  const info = await gh<any>(`/repos/${owner}/${name}`, token);
  const ref = branch || info.default_branch;
  const tree = await gh<any>(`/repos/${owner}/${name}/git/trees/${encodeURIComponent(ref)}?recursive=1`, token);
  const files = (tree.tree || [])
    .filter((n: any) => n.type === "blob")
    .slice(0, 400)
    .map((n: any) => ({ path: n.path, size: n.size }));
  return { branch: ref, default_branch: info.default_branch, files, truncated: Boolean(tree.truncated) };
}

export async function readFile(repo: string, pathname: string, branch: string, token: string) {
  const { owner, repo: name } = parseRepo(repo);
  const r = await gh<any>(`/repos/${owner}/${name}/contents/${encodeURIComponent(pathname).replace(/%2F/g, "/")}${branch ? `?ref=${encodeURIComponent(branch)}` : ""}`, token);
  if (Array.isArray(r) || r.type !== "file") throw new Error("not a file");
  const text = Buffer.from(r.content || "", r.encoding === "base64" ? "base64" : "utf8").toString("utf8");
  return { path: r.path, sha: r.sha, size: r.size, content: text.slice(0, 20000), truncated: text.length > 20000 };
}

export async function writeFile(repo: string, pathname: string, content: string, message: string, branch: string, token: string) {
  const { owner, repo: name } = parseRepo(repo);
  const p = `/repos/${owner}/${name}/contents/${encodeURIComponent(pathname).replace(/%2F/g, "/")}`;
  let sha: string | undefined;
  try {
    const cur = await gh<any>(`${p}${branch ? `?ref=${encodeURIComponent(branch)}` : ""}`, token);
    if (cur?.sha) sha = cur.sha;
  } catch {
    // new file
  }
  const r = await gh<any>(p, token, {
    method: "PUT",
    body: JSON.stringify({
      message: message || `chore: update ${pathname} via chromed`,
      content: Buffer.from(content, "utf8").toString("base64"),
      ...(sha ? { sha } : {}),
      ...(branch ? { branch } : {}),
    }),
  });
  return { commit: r.commit?.sha, url: r.commit?.html_url, path: pathname };
}

export async function listCommits(repo: string, branch: string, token: string) {
  const { owner, repo: name } = parseRepo(repo);
  const r = await gh<any[]>(`/repos/${owner}/${name}/commits?per_page=15${branch ? `&sha=${encodeURIComponent(branch)}` : ""}`, token);
  return r.map((c) => ({
    sha: c.sha.slice(0, 7),
    message: String(c.commit?.message || "").split("\n")[0],
    author: c.commit?.author?.name,
    date: c.commit?.author?.date,
    url: c.html_url,
  }));
}

export async function listIssues(repo: string, token: string) {
  const { owner, repo: name } = parseRepo(repo);
  const r = await gh<any[]>(`/repos/${owner}/${name}/issues?state=open&per_page=20`, token);
  return r
    .filter((i) => !i.pull_request)
    .map((i) => ({ number: i.number, title: i.title, body: (i.body || "").slice(0, 600), labels: (i.labels || []).map((l: any) => l.name), url: i.html_url }));
}

export async function createIssue(repo: string, title: string, body: string, token: string) {
  const { owner, repo: name } = parseRepo(repo);
  const r = await gh<any>(`/repos/${owner}/${name}/issues`, token, {
    method: "POST",
    body: JSON.stringify({ title, body }),
  });
  return { number: r.number, url: r.html_url };
}
