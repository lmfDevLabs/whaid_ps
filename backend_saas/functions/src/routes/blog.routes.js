import {createBlogPublisherAuth} from "../middleware/blog-auth.js";
import express from "express";
import {
  createPostController,
  listPublishedPosts,
  getPublishedPostBySlug,
} from "../controllers/blog.controller.js";

const router = new express.Router();

router.post("/posts", createBlogPublisherAuth(),
    express.json({limit: "256kb", strict: true}), createPostController());

router.get("/posts", listPublishedPosts);
router.get("/posts/:slug", getPublishedPostBySlug);

export default router;
