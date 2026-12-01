import {parseBlogPayload} from "../validation/blog.schema.js";
import {
  createPublishedPost,
  getPublishedPosts,
  getPublishedPostBySlug as findPublishedPostBySlug,
} from "../services/blog.service.js";

export const listPublishedPosts = async (req, res) => {
  try {
    const posts = await getPublishedPosts();

    res.json({
      ok: true,
      count: posts.length,
      posts,
    });
  } catch (error) {
    console.error("Error listing published blog posts", error);
    res.status(500).json({ok: false, error: "Internal server error"});
  }
};

export const getPublishedPostBySlug = async (req, res) => {
  try {
    const post = await findPublishedPostBySlug(req.params.slug);

    if (!post) {
      return res.status(404).json({ok: false, error: "Post not found"});
    }

    return res.json({ok: true, post});
  } catch (error) {
    console.error("Error getting published blog post by slug", error);
    return res.status(500).json({ok: false, error: "Internal server error"});
  }
};

export const createPostController = (publish = createPublishedPost) => async (req, res) => {
  if (!req.is("application/json")) {
    return res.status(415).json({ok: false, code: "JSON_REQUIRED"});
  }
  const data = parseBlogPayload(req.body);
  if (!data) {
    return res.status(400).json({ok: false, code: "INVALID_POST"});
  }
  try {
    const post = await publish(data, req.blogPublisherUid);
    return res.status(201).json({ok: true, post});
  } catch (error) {
    if (error.code === "BLOG_SLUG_EXISTS") {
      return res.status(409).json({ok: false, code: "SLUG_EXISTS"});
    }
    console.error("Error creating blog post", error.code);
    return res.status(500).json({ok: false, error: "Internal server error"});
  }
};
