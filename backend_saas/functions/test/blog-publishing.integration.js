import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {getFirestore} from "firebase-admin/firestore";
import {createPublishedPost, getPublishedPosts, getPublishedPostBySlug} from "../src/services/blog.service.js";
import {parseBlogPayload} from "../src/validation/blog.schema.js";

// Never run this write test against a real Firebase project.
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.GCLOUD_PROJECT?.startsWith("demo-")) {
  throw new Error("Requires Firestore emulator and a demo-* GCLOUD_PROJECT");
}

test("Firestore: concurrent creation, public reads and legacy slug conflicts", async () => {
  const db = getFirestore();
  const slug = `test-${randomUUID()}`;
  const legacySlug = `${slug}-legacy`;
  const legacyRef = db.collection("blog_posts").doc(`${slug}-random-id`);
  const data = parseBlogPayload({title: "Integration test", slug, excerpt: "Test", content: "# Markdown\n", author: "Test"});
  try {
    const results = await Promise.allSettled([
      createPublishedPost(data, "test-editor"),
      createPublishedPost(data, "test-editor"),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.find((result) => result.status === "rejected").reason.code, "BLOG_SLUG_EXISTS");
    const post = await getPublishedPostBySlug(slug);
    assert.equal(post.content, data.content);
    assert.ok((await getPublishedPosts()).some((item) => item.slug === slug));
    const stored = (await db.collection("blog_posts").doc(slug).get()).data();
    assert.equal(stored.created_by, "test-editor");
    assert.equal(stored.status, "published");
    assert.ok(stored.published_at.toDate() instanceof Date);
    await legacyRef.set({...data, slug: legacySlug, status: "draft"});
    await assert.rejects(createPublishedPost({...data, slug: legacySlug}, "test-editor"), {code: "BLOG_SLUG_EXISTS"});
    assert.equal((await legacyRef.get()).data().status, "draft");
  } finally {
    await Promise.all([db.collection("blog_posts").doc(slug).delete(), legacyRef.delete()]);
    await db.terminate();
  }
});
