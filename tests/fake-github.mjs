// An in-memory stand-in for the parts of GitHub's API that the admin panel uses.
import { createHash } from "node:crypto";

const hash = (...parts) => createHash("sha1").update(JSON.stringify(parts)).digest("hex");

export class FakeGitHub {
  constructor(files, token = "good-key") {
    this.token = token;
    this.blobs = new Map();
    this.trees = new Map();
    this.commits = new Map();
    this.writable = true;
    this.log = [];
    this.beforeRefUpdate = null;
    this.head = this.commit(Object.fromEntries(Object.entries(files).map(([path, data]) => [path, this.blob(data)])), []);
  }

  blob(data) {
    const bytes = Buffer.from(data);
    const sha = createHash("sha1").update(bytes).digest("hex");
    this.blobs.set(sha, bytes);
    return sha;
  }

  commit(tree, parents, message = "") {
    const treeSha = hash("tree", tree);
    this.trees.set(treeSha, tree);
    const sha = hash("commit", treeSha, parents, message, this.commits.size);
    this.commits.set(sha, { tree: treeSha, parents, message });
    return sha;
  }

  get files() {
    return this.trees.get(this.commits.get(this.head).tree);
  }

  read(path) {
    return this.blobs.get(this.files[path])?.toString();
  }

  /** Another person's commit. */
  change(path, data) {
    this.head = this.commit({ ...this.files, [path]: this.blob(data) }, [this.head], "other");
  }

  handle(method, url, headers, body) {
    const { pathname, searchParams } = new URL(url);
    this.log.push(`${method} ${pathname}`);
    const reply = (status, json) => ({ status, json });
    if (headers.authorization !== `Bearer ${this.token}`) return reply(401, { message: "Bad credentials" });
    if (!pathname.startsWith("/repos/owner/site")) return reply(404, { message: "Not Found" });
    if (method !== "GET" && !this.writable) return reply(403, { message: "Resource not accessible by personal access token" });
    const path = decodeURIComponent(pathname.slice("/repos/owner/site".length));

    if (path === "") return reply(200, { default_branch: "main" });
    if (path === "/git/ref/heads/main") return reply(200, { object: { sha: this.head } });
    if (path.startsWith("/contents/")) {
      const ref = searchParams.get("ref");
      const tree = this.trees.get(this.commits.get(ref === "main" ? this.head : ref).tree);
      const sha = tree[path.slice("/contents/".length)];
      return sha ? reply(200, { sha, content: this.blobs.get(sha).toString("base64").replace(/.{60}/g, "$&\n") }) : reply(404, { message: "Not Found" });
    }
    if (path === "/git/blobs") return reply(201, { sha: this.blob(Buffer.from(body.content, body.encoding)) });
    if (path.startsWith("/git/commits/")) return reply(200, { tree: { sha: this.commits.get(path.split("/").pop()).tree } });
    if (path === "/git/commits") {
      const sha = hash("commit", body, this.commits.size);
      this.commits.set(sha, body);
      return reply(201, { sha });
    }
    if (path.startsWith("/git/trees/")) {
      return reply(200, { tree: Object.keys(this.trees.get(path.split("/").pop())).map((p) => ({ path: p })) });
    }
    if (path === "/git/trees") {
      const tree = { ...this.trees.get(body.base_tree) };
      for (const entry of body.tree) {
        if (entry.sha === null) {
          if (!tree[entry.path]) return reply(422, { message: "GitRPC::BadObjectState" });
          delete tree[entry.path];
        } else {
          tree[entry.path] = entry.sha ?? this.blob(entry.content);
        }
      }
      const sha = hash("tree", tree);
      this.trees.set(sha, tree);
      return reply(201, { sha });
    }
    if (path === "/git/refs/heads/main" && method === "PATCH") {
      this.beforeRefUpdate?.();
      if (this.commits.get(body.sha).parents[0] !== this.head) return reply(422, { message: "Update is not a fast forward" });
      this.head = body.sha;
      return reply(200, { object: { sha: this.head } });
    }
    return reply(404, { message: `Not faked: ${method} ${path}` });
  }
}
