import {initializeApp, getApps} from "firebase-admin/app";
import {getFirestore, Timestamp} from "firebase-admin/firestore";
import {timestampToIsoString} from "../utils/timestamps.js";
import {normalizeBlogTags} from "../utils/blog-tags.js";

if (!getApps().length) {
  initializeApp();
}

const db = getFirestore();
const BLOG_POSTS_COLLECTION = "blog_posts";
const PUBLISHED_STATUS = "published";

const safeString = (value) => (typeof value === "string" ? value : "");
const safeNullableString = (value) => (
  typeof value === "string" && value ? value : null
);
const safeStringArray = (value) => (
  Array.isArray(value) ?
    value.filter((item) => typeof item === "string" && item) :
    []
);

const mapBasePost = (doc) => {
  const data = doc.data() || {};

  // Centralizamos los defaults para que Firestore pueda omitir opcionales
  // sin obligar al frontend a defenderse contra `undefined` en cada render.
  return {
    id: doc.id,
    title: safeString(data.title),
    slug: safeString(data.slug),
    excerpt: safeString(data.excerpt),
    cover_image_url: safeNullableString(data.cover_image_url),
    author: safeString(data.author),
    avatar_author: safeNullableString(data.avatar_author),
    role_author: safeNullableString(data.role_author),
    // `tags` es el campo canónico. Algunos documentos antiguos guardaron un
    // solo string; la API mantiene una salida homogénea sin migrar Firestore.
    tags: normalizeBlogTags(data.tags),
    published_at: timestampToIsoString(data.published_at),
  };
};

const mapPostListItem = (doc) => mapBasePost(doc);

const mapPostDetail = (doc) => {
  const data = doc.data() || {};

  return {
    ...mapBasePost(doc),
    // El contenido se entrega crudo: Markdown vive solo en el frontend y no se
    // normaliza, parsea ni transforma en la API.
    content: safeString(data.content),
    images: safeStringArray(data.images),
    video_url: safeNullableString(data.video_url),
    keyshot: safeNullableString(data.keyshot),
  };
};

const publishedPostsQuery = () => db
    .collection(BLOG_POSTS_COLLECTION)
    .where("status", "==", PUBLISHED_STATUS);

const sortByPublishedDateDesc = (left, right) => {
  const leftDate = left.published_at ?
    new Date(left.published_at).getTime() :
    0;
  const rightDate = right.published_at ?
    new Date(right.published_at).getTime() :
    0;

  return rightDate - leftDate;
};

export const getPublishedPosts = async () => {
  // No usamos orderBy("published_at") porque Firestore excluye documentos sin
  // ese campo. `published_at` es opcional, así que ordenamos en memoria y los
  // posts sin fecha quedan al final sin desaparecer del listado.
  const snapshot = await publishedPostsQuery().get();

  return snapshot.docs.map(mapPostListItem).sort(sortByPublishedDateDesc);
};

export const getPublishedPostBySlug = async (slug) => {
  const safeSlug = safeString(slug);

  if (!safeSlug) {
    return null;
  }

  const snapshot = await publishedPostsQuery()
      .where("slug", "==", safeSlug)
      .limit(1)
      .get();

  if (!snapshot.empty) {
    return mapPostDetail(snapshot.docs[0]);
  }

  // Fallback controlado: si un post publicado aún no tiene `slug`, el frontend
  // enlaza usando `id`. Esto mantiene navegable una única entrada real sin
  // cambiar el modelo ni inventar slugs en la API.
  const doc = await db.collection(BLOG_POSTS_COLLECTION).doc(safeSlug).get();

  const data = doc.data() || {};

  if (!doc.exists || data.status !== PUBLISHED_STATUS) {
    return null;
  }

  return mapPostDetail(doc);
};

// Using the slug as ID makes concurrent POST retries contend on one document.
// Also query existing manually-created documents, whose IDs may be unrelated.
export const createPublishedPost = async (data, publisherUid, firestore = db) => {
  const collection = firestore.collection(BLOG_POSTS_COLLECTION);
  const ref = collection.doc(data.slug);
  await firestore.runTransaction(async (transaction) => {
    const existing = await transaction.get(ref);
    const sameSlug = await transaction.get(
        collection.where("slug", "==", data.slug).limit(1),
    );
    if (existing.exists || !sameSlug.empty) {
      const error = new Error("A post with this slug already exists");
      error.code = "BLOG_SLUG_EXISTS";
      throw error;
    }
    const now = Timestamp.now();
    transaction.create(ref, {
      ...data,
      published_at: data.published_at ? Timestamp.fromDate(data.published_at) : now,
      created_at: now,
      updated_at: now,
      created_by: publisherUid,
    });
  });
  const doc = await ref.get();
  return mapPostDetail(doc);
};
