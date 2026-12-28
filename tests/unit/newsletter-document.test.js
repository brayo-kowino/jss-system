import { describe, expect, it } from "vitest";
import { buildNewsletterDocument } from "../../js/components/newsletter-document.js";
import { newsletterPageBreaks } from "../../js/services/newsletter-pagination.js";

describe("Newsletter documents", () => {
  it("renders a body-only issue with the default letterhead and paper format", () => {
    const issue = buildNewsletterDocument({ title: "School news", body: "A legacy update." }, {
      schoolName: "Example School", motto: "Learning together", email: "office@example.org",
    });
    expect(issue.matches(".nl-layout--letterhead.nl-paper--a4")).toBe(true);
    expect(issue.querySelector(".nl-title").textContent).toBe("School news");
    expect(issue.querySelector(".nl-copy").textContent).toBe("A legacy update.");
    expect(issue.querySelector(".nl-contacts").textContent).toBe("office@example.org");
  });

  it("renders the saved design, edition and story order", () => {
    const issue = buildNewsletterDocument({
      title: "School news", issue: "Term 2", layout: "magazine", paper: "letter",
      principalMessage: "Welcome back.", sections: [
        { title: "Arts", body: "An update.", photoPosition: "right", imageUrl: "/arts.jpg" },
        { title: "Sports", photoPosition: "wide", imageUrl: "/sports.jpg" },
      ],
    }, { principalName: "Demo Principal", principalTitle: "Head Teacher" });
    expect(issue.matches(".nl-layout--magazine.nl-paper--letter")).toBe(true);
    expect(issue.querySelector(".nl-message h2").textContent).toBe("From the Head Teacher");
    expect(issue.querySelector(".nl-signoff").textContent).toBe("Demo Principal");
    expect(issue.querySelector(".nl-edition").textContent).toBe("Term 2");
    const stories = [...issue.querySelectorAll(".nl-story")];
    expect(stories.map((story) => story.querySelector("h2").textContent)).toEqual(["Arts", "Sports"]);
    expect(stories[0].classList.contains("nl-story--right")).toBe(true);
    expect(stories[1].classList.contains("nl-story--wide")).toBe(true);
  });

  it("breaks before overlapping image and text bands and makes progress through oversized blocks", () => {
    expect(newsletterPageBreaks(260, 100, [[178, 190], [94, 110], [80, 97]])).toEqual([80, 178, 260]);
    expect(newsletterPageBreaks(180, 100, [[0, 120]])).toEqual([100, 180]);
  });
});
