import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

const branches = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/branches" }),
  schema: z.object({
    name: z.string(),
    tagline: z.string(),
    format: z.string(),
    features: z.array(z.string()),
    hours: z.object({
      dineIn: z.string().optional(),
      delivery: z.string().optional(),
      daily: z.string().optional(),
    }),
    address: z.string(),
    // Structured address parts for schema.org PostalAddress (WP-S2b). `address` stays the
    // human street line; these feed addressLocality / addressRegion / postalCode.
    locality: z.string().optional(),
    region: z.string().optional(),
    postalCode: z.string().optional(),
    // Pin coordinates for schema.org GeoCoordinates — Ian supplies (Google Maps → right-click pin).
    geo: z.object({ lat: z.number(), lng: z.number() }).optional(),
    mapUrl: z.string().url(),
    phone: z.string().optional().nullable(),
    order: z.number(),
    storeId: z.string().optional(),
    storeCode: z.string().optional().nullable(), // v2 store code; empty = the branch is on v1
    note: z.string().optional(),
    social: z
      .object({
        facebook: z.string().optional().nullable(), // m.me link used by "Message on Facebook"
        facebookPage: z.string().optional().nullable(), // https://www.facebook.com/<page> — for schema sameAs
        instagram: z.string().optional().nullable(),
      })
      .optional(),
  }),
});

const events = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/events" }),
  schema: z.object({
    title: z.string(),
    date: z.coerce.date(),
    branch: z.enum(["lipa", "malvar", "davao", "padre-garcia", "all"]).default("all"),
    excerpt: z.string(),
    featured: z.boolean().default(false),
    image: z.string().optional(),
    // Short SERP title (<= 50 chars, " | SharEat" is added) and meta description (<= 155).
    seoTitle: z.string().optional(),
    metaDescription: z.string().optional(),
    // Unpublished: left out of the list, the page, and the sitemap until there is real news.
    hidden: z.boolean().default(false),
  }),
});

const packageCopy = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/packageCopy" }),
  schema: z.object({
    baseName: z.string(),
    description: z.string().optional(),
    meats: z.array(z.string()).optional(),
  }),
});

export const collections = {
  branches,
  events,
  packageCopy,
};
