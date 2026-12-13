import { describe, expect, it } from "vitest";
import { escapeLittleText, toCommentary } from "../src/linkedin/littleText.js";

describe("escapeLittleText", () => {
  it("escapes every reserved character", () => {
    expect(escapeLittleText("a|b{c}d@e[f]g(h)i<j>k#l\\m*n_o~p")).toBe(
      "a\\|b\\{c\\}d\\@e\\[f\\]g\\(h\\)i\\<j\\>k\\#l\\\\m\\*n\\_o\\~p",
    );
  });

  it("leaves ordinary text and unicode alone", () => {
    expect(escapeLittleText("Привет, мир! 🚀 100% done.")).toBe("Привет, мир! 🚀 100% done.");
  });
});

describe("toCommentary", () => {
  it("turns #words into hashtag templates", () => {
    expect(toCommentary("Shipping #TypeScript and #MCP today")).toBe(
      "Shipping {hashtag|\\#|TypeScript} and {hashtag|\\#|MCP} today",
    );
  });

  it("supports non-latin hashtags and underscores", () => {
    expect(toCommentary("#разработка #ai_agents")).toBe("{hashtag|\\#|разработка} {hashtag|\\#|ai\\_agents}");
  });

  it("does not treat C# or a lone # as hashtags", () => {
    expect(toCommentary("C# is fine, # alone too")).toBe("C\\# is fine, \\# alone too");
  });

  it("escapes text around hashtags", () => {
    expect(toCommentary("(see) #news")).toBe("\\(see\\) {hashtag|\\#|news}");
  });

  it("can keep # literal", () => {
    expect(toCommentary("#literal", { hashtags: false })).toBe("\\#literal");
  });
});
