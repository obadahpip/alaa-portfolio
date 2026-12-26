// Reads and saves the site through GitHub's API. Every publish is one commit.

const API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

/** Someone else published after this copy of the content was loaded. */
export class ConflictError extends GitHubError {}

const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

function decodeText(base64) {
  const bytes = Uint8Array.from(atob(base64.replace(/\s/g, "")), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodeBlob(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.onerror = () => reject(new GitHubError("A file couldn't be read. Choose it again."));
    reader.readAsDataURL(blob);
  });
}

export class Repository {
  constructor({ owner, name, token }) {
    this.base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    this.token = token;
    this.branch = "main";
  }

  async request(path, { method = "GET", body } = {}) {
    let response;
    try {
      response = await fetch(API + this.base + path, {
        method,
        cache: "no-store",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${this.token}`,
          "x-github-api-version": "2022-11-28",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body && JSON.stringify(body),
      });
    } catch {
      throw new GitHubError("GitHub can't be reached. Check your connection and try again.");
    }
    if (response.ok) return response.json();

    const detail = await response.json().then((data) => data.message, () => "");
    const { status } = response;
    if (status === 401) throw new GitHubError("GitHub didn't accept this access key. It may be mistyped, expired or deleted.", status);
    if (status === 429 || (status === 403 && response.headers.get("x-ratelimit-remaining") === "0")) {
      throw new GitHubError("GitHub is limiting requests right now. Wait a few minutes and try again.", status);
    }
    if (status === 403) throw new GitHubError("This access key can't change the site. It needs Contents set to Read and write.", status);
    if (status === 404) throw new GitHubError("The repository or a file in it wasn't found. Check the repository name and that the access key includes it.", status);
    throw new GitHubError(`GitHub answered with an error (${status}${detail ? `: ${detail}` : ""}).`, status);
  }

  async connect() {
    const info = await this.request("");
    if (info.permissions?.push === false) {
      throw new GitHubError("This access key can't change the site. It needs Contents set to Read and write.", 403);
    }
    this.branch = info.default_branch;
  }

  /** The latest commit, always read fresh. */
  async head() {
    const ref = await this.request(`/git/ref/heads/${encodePath(this.branch)}`);
    return ref.object.sha;
  }

  async readText(path, commit) {
    const file = await this.request(`/contents/${encodePath(path)}?ref=${encodeURIComponent(commit || this.branch)}`);
    return { sha: file.sha, text: decodeText(file.content) };
  }

  /**
   * Saves files and removals in one commit.
   * files: [{path, blob}] or [{path, text}]. An entry can also be {path, update(oldText)}.
   * expect: {path, sha}. Nothing is saved when that file has changed since it was read.
   * Returns the new sha of the expected file.
   */
  async publish({ files, remove = [], expect, message, onProgress = () => {} }) {
    await this.assertUnchanged(expect, await this.head());

    // Uploads come first: they are slow, and can't affect the site until the commit.
    const uploads = files.filter((f) => f.blob);
    const uploaded = [];
    for (const [i, file] of uploads.entries()) {
      onProgress(`Uploading file ${i + 1} of ${uploads.length}`);
      const blob = await this.request("/git/blobs", {
        method: "POST",
        body: { content: await encodeBlob(file.blob), encoding: "base64" },
      });
      uploaded.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
    }

    onProgress("Saving");
    for (let attempt = 1; ; attempt++) {
      const parent = await this.head();
      await this.assertUnchanged(expect, parent);
      const entries = [...uploaded];
      for (const file of files.filter((f) => !f.blob)) {
        const content = file.update ? file.update((await this.readText(file.path, parent)).text) : file.text;
        entries.push({ path: file.path, mode: "100644", type: "blob", content });
      }
      const { tree } = await this.request(`/git/commits/${parent}`);
      if (remove.length) {
        // GitHub refuses the whole save if asked to remove a file that isn't there.
        const existing = await this.request(`/git/trees/${tree.sha}?recursive=1`);
        const paths = new Set(existing.tree.map((entry) => entry.path));
        for (const path of remove) {
          if (paths.has(path)) entries.push({ path, mode: "100644", type: "blob", sha: null });
        }
      }
      const newTree = await this.request("/git/trees", { method: "POST", body: { base_tree: tree.sha, tree: entries } });
      const commit = await this.request("/git/commits", {
        method: "POST",
        body: { message, tree: newTree.sha, parents: [parent] },
      });
      try {
        await this.request(`/git/refs/heads/${encodePath(this.branch)}`, {
          method: "PATCH",
          body: { sha: commit.sha, force: false },
        });
      } catch (error) {
        // The branch moved in the meantime. Start again from its new latest commit.
        if (error.status === 422 && attempt < 3) continue;
        throw error;
      }
      return (await this.readText(expect.path, commit.sha)).sha;
    }
  }

  async assertUnchanged(expect, commit) {
    const { sha } = await this.readText(expect.path, commit);
    if (sha !== expect.sha) {
      throw new ConflictError("The site was changed somewhere else after you opened this page. Reload to get the latest version, then make your changes again.");
    }
  }
}

/** On an address like user.github.io/portfolio/admin/, the repository can be worked out. */
export function guessRepository({ hostname, pathname }) {
  const match = /^([\w-]+)\.github\.io$/i.exec(hostname);
  if (!match) return "";
  const [first] = pathname.split("/").filter(Boolean);
  return `${match[1]}/${first && first !== "admin" ? first : hostname}`;
}
