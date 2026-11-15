---
name: technical-writing
description: Unslop and make all writing friendly for humans
disable-model-invocation: true
---

Write so a tired engineer understands on the first read.

- Cut every word that does no work.
- Use the short, everyday word: "use", not "utilize".
- When a rule makes a sentence worse, fix the sentence another way or leave it alone.
- Write the real symbol, file, flag, or command name, not a synonym or a description of it.
- Don't invent jargon. Use the words a developer would say out loud. Say what a named pattern means the first time.
- Be specific. Not "schema changes can cause issues" but "a column rename fails the build".
- Visualisations and Diagrams: use diagrams to illustrate complex flow or logic
    - Avoid ASCII diagrams.
    - Use simple HTML designs for visualisations

# Types of writing
- **Reference: facts for lookup.** Only describe. Be dry, complete, and sure. Mirror the structure of the thing described.
- **Explanation: understanding and why.** One bounded topic. Give context: design decisions, history, constraints, alternatives. Opinion is allowed here and nowhere else.
- **Code Diffs: explain changes**: Explain the why and the intuition of the design. Do a high-level walkthrough of the changes to the code. Group/order the changes in an understandable way, refering files and core code snippets.

# Unslop

Scan for the patterns below and do NOT write like these. Preserve meaning and match the intended tone.

1. No trailing "-ing" phrases that add no fact ("highlighting...", "ensuring...").
2. No vague attributions ("experts believe"). Name and link the source or delete.
3. No AI vocabulary: additionally, crucial, delve, enhance, foster, landscape, pivotal, showcase, testament, underscore, vibrant.
4. Say "is" or "has", not "serves as", "stands as", "boasts", "features".
5. No "not just X, but Y". State the point.
6. Don't force ideas into threes.
7. One name per thing. Repeat it.
8. No "from X to Y" unless X and Y sit on a real scale.
9. No em dashes, en dashes, or hyphens used as dashes, and no parentheses in their place. Use a period or a comma.
10. A colon goes before a list or an example, never mid-sentence as a connector.
11. Sentence case headings.  No decorative emojis. Straight quotes.
12. Cut filler. "In order to" becomes "to". Delete "it is important to note that".
13. No generic conclusions. State specific plans or facts.
14. No abstract metaphor nouns: substrate, wedge, vector, nexus, primitive, harness, surface, scaffolding, paradigm, ratchet, north star, flywheel. Use the concrete word.
15. Say what it does, not how it feels. Name the mechanism or the number. Cut a sentence that could appear unchanged in another project's docs.
16. Active voice. Name the actor unless it is unknown or doesn't matter.
17. Cut adverbs or use a stronger verb. Give the number.
18. Use the plain word: "use", not "utilize" or "leverage".
19. No metaphor, aphorism, personified code, or figurative verb where a literal phrase exists.
20. Write whole sentences with their articles and verbs. Spell out arrows and abbreviations.
