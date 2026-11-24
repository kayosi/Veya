"use client";

import type { PostDto } from "@veya/shared";
import { type RefObject, useEffect } from "react";
import { tracker } from "@/lib/tracker";

/**
 * Reports, once each: the post was on screen (half visible for a second), its audio/video was played,
 * and it was listened to (90%) to the end. Nothing is reported for your own posts or when signed out.
 */
export function usePostTracking(
  ref: RefObject<HTMLElement | null>,
  post: Pick<PostDto, "id" | "mine" | "status">,
  active: boolean,
) {
  const { id, mine, status } = post;
  useEffect(() => {
    const el = ref.current;
    if (
      !active ||
      mine ||
      status !== "published" ||
      !el ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          timer = setTimeout(() => {
            tracker.impression(id);
            io.disconnect();
          }, 1000);
        } else if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => {
      if (timer) clearTimeout(timer);
      io.disconnect();
    };
  }, [ref, id, mine, status, active]);
}

/** Handlers for an <audio> or <video> element showing a post. */
export function mediaTracking(postId: string, active: boolean) {
  if (!active) return {};
  return {
    onPlay: () => tracker.play(postId),
    onTimeUpdate: (e: { currentTarget: HTMLMediaElement }) => {
      const m = e.currentTarget;
      if (m.duration > 0 && m.currentTime / m.duration >= 0.9) tracker.complete(postId);
    },
    onEnded: () => tracker.complete(postId),
  };
}
