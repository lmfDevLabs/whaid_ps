import test from "node:test";
import assert from "node:assert/strict";
import {parseBlogPayload} from "../src/validation/blog.schema.js";
import {createBlogPublisherAuth} from "../src/middleware/blog-auth.js";
import {createPostController} from "../src/controllers/blog.controller.js";
import {createPublishedPost} from "../src/services/blog.service.js";
import app from "../src/app.js";

const valid = {title: " Mi artículo ", slug: "mi-articulo", excerpt: "Resumen", content: "# Markdown\n\n    code  \n", author: "Whaid"};
const response = () => ({statusCode: 200, status(code) {
  this.statusCode = code; return this;
}, json(body) {
  this.body = body; return this;
}});

test("validates fields, preserves Markdown and defaults to published", () => {
  const data = parseBlogPayload({...valid, tags: [" IA ", "IA"], images: ["gs://bucket/image.png"]});
  assert.equal(data.title, "Mi artículo");
  assert.equal(data.content, valid.content);
  assert.equal(data.status, "published");
  assert.deepEqual(data.tags, ["IA"]);
  assert.equal(data.cover_image_url, null);
});

test("rejects invalid fields, traversal, unsafe media and injected audit fields", () => {
  for (const change of [{title: " "}, {slug: "../foo"}, {slug: "UPPER case"}, {content: "x".repeat(180001)}, {author: 42}, {status: "draft"}, {tags: "legacy"}, {images: ["javascript:alert(1)"]}, {cover_image_url: "javascript:alert(1)"}, {video_url: "gs://bucket/video"}, {created_by: "attacker"}, {published_at: "2026-02-30T00:00:00Z"}, {published_at: "tomorrow"}, {published_at: null}]) {
    assert.equal(parseBlogPayload({...valid, ...change}), null);
  }
  assert.equal(parseBlogPayload(null), null);
  assert.equal(parseBlogPayload([]), null);
  assert.equal(parseBlogPayload({...valid, published_at: "2026-12-01T00:00:00Z"}).published_at.toISOString(), "2026-12-01T00:00:00.000Z");
});

test("missing or malformed credentials never reach token verification", async () => {
  for (const header of [undefined, "Basic foo", "Bearer", "Bearer a b"]) {
    const res = response();
    await createBlogPublisherAuth(() => assert.fail("must not verify"))({get: () => header}, res, () => assert.fail("must not authorize"));
    assert.equal(res.statusCode, 401);
  }
});

test("expired, revoked, disabled and invalid credentials fail closed", async () => {
  for (const code of ["auth/id-token-expired", "auth/id-token-revoked", "auth/user-disabled", "auth/argument-error"]) {
    const res = response();
    await createBlogPublisherAuth(async () => {
      throw Object.assign(new Error(), {code});
    })({get: () => "Bearer token"}, res, () => assert.fail("must not authorize"));
    assert.equal(res.statusCode, 401);
  }
});

test("only an explicit boolean publisher claim allows writes", async () => {
  for (const claims of [{}, {admin: true}, {blogPublisher: "true"}, {blogPublisher: false}]) {
    const res = response();
    await createBlogPublisherAuth(async () => claims)({get: () => "Bearer token"}, res, () => assert.fail("must not authorize"));
    assert.equal(res.statusCode, 403);
  }
  const req = {get: () => "Bearer token"};
  let allowed = false;
  await createBlogPublisherAuth(async (token) => {
    assert.equal(token, "token"); return {uid: "editor", blogPublisher: true};
  })(req, response(), () => {
    allowed = true;
  });
  assert.equal(allowed, true);
  assert.equal(req.blogPublisherUid, "editor");
});

test("controller returns 201, 400, 415 and 409 without leaking errors", async () => {
  const controller = createPostController(async (data, uid) => {
    assert.equal(uid, "editor"); return {id: data.slug, ...data};
  });
  const req = {is: () => true, body: valid, blogPublisherUid: "editor"};
  const res = response();
  await controller(req, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.post.id, valid.slug);
  const invalid = response();
  await controller({...req, body: {...valid, slug: "bad/slug"}}, invalid);
  assert.equal(invalid.statusCode, 400);
  const wrongType = response();
  await controller({...req, is: () => false}, wrongType);
  assert.equal(wrongType.statusCode, 415);
  const duplicate = response();
  await createPostController(async () => {
    throw Object.assign(new Error("private"), {code: "BLOG_SLUG_EXISTS"});
  })(req, duplicate);
  assert.equal(duplicate.statusCode, 409);
  assert.deepEqual(duplicate.body, {ok: false, code: "SLUG_EXISTS"});
});

const fakeStore = ({existing = false, legacy = false} = {}) => {
  let stored;
  const ref = {get: async () => ({id: valid.slug, data: () => stored})};
  const query = {limit: () => query};
  const collection = {doc: (slug) => {
    assert.equal(slug, valid.slug); return ref;
  }, where: (...args) => {
    assert.deepEqual(args, ["slug", "==", valid.slug]); return query;
  }};
  return {collection: () => collection, runTransaction: async (callback) => callback({
    get: async (target) => target === ref ? {exists: existing} : {empty: !legacy},
    create: (target, value) => {
      assert.equal(target, ref); stored = value;
    },
  }), stored: () => stored};
};

test("service prevents overwriting slug IDs and legacy documents", async () => {
  for (const flags of [{existing: true}, {legacy: true}]) {
    const store = fakeStore(flags);
    await assert.rejects(createPublishedPost(parseBlogPayload(valid), "editor", store), {code: "BLOG_SLUG_EXISTS"});
    assert.equal(store.stored(), undefined);
  }
});

test("service persists audit fields and returns the public post model", async () => {
  const store = fakeStore();
  const post = await createPublishedPost(parseBlogPayload(valid), "editor", store);
  assert.equal(store.stored().created_by, "editor");
  assert.equal(store.stored().created_at.toMillis(), store.stored().published_at.toMillis());
  assert.equal(post.content, valid.content);
  assert.ok(post.published_at);
  assert.equal(post.created_by, undefined);
});

test("both actual Express POST mounts authenticate before body parsing", async () => {
  for (const path of ["/blog/posts", "/api/blog/posts"]) {
    const req = {url: path, method: "POST", headers: {"content-type": "application/json"}};
    const headers = {};
    const result = await new Promise((resolve, reject) => {
      const res = {setHeader: (key, value) => {
        headers[key] = value;
      }, getHeader: (key) => headers[key], end: (body) => resolve({status: res.statusCode, body: JSON.parse(body)})};
      app.handle(req, res, reject);
    });
    assert.equal(result.status, 401);
    assert.equal(result.body.code, "UNAUTHENTICATED");
  }
});
