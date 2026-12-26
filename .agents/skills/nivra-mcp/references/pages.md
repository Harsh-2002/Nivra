# Author a private Page

- Lead with the takeaway. Use a readable hierarchy, deliberate spacing, one restrained accent, and visuals that explain the content.
- Write one UTF-8 HTML file (≤1 MiB) with a viewport meta tag and inline CSS, JS, SVG, or data assets. Embed only approved static values. Exclude secrets, external requests, persistent storage, and dependencies that need a build step.
- Keep core visuals and controls usable at 320px. Scale SVGs with `viewBox`; put wide diagrams or tables in a labeled, focusable scroller with a visible pan hint.
- Check 320, 390, 768, and 1440px in light and dark. Verify no page-level horizontal overflow, visible focus, keyboard interaction, touch targets, and reduced motion. Say which checks you could not run.
- Return the private link from Nivra. Only the owner can publish or revoke a saved snapshot in the browser.
