### Spike

**The spike is a throwaway, used to drive the design decision. The real build follow the main lead.**

Do not over plan, identify the points of uncertainty the spike aims to make clear and make the decision. The rigor is in picking the right design cheaply. Propose variations the user didn't ask for, throw an approach away and try another.

1. Scope the decision the prototype exists to make: which layout, which interaction, which density, or for an empirical fork which behavior, timing, or approach. No decision means no needs to spike
2. Gather references when the design space is open. Search for prior art, reference papers from major conferences/labs with code references, summarize a moodboard of themes, palettes, and layouts.
3. Build throwaway in an isolated scratch dir, separate from production source. For a visual decision, vanilla HTML/CSS/JS or the lightest stack that renders the idea and let the user decide. For a performance or quality decision, profile, run evaluations and benchmark with reference-able methodology. For architecture, compare for clarity, simplicity and maintainability.
4. When comparing alternatives, build them behind one switcher (runnable flag in script, or button on UI), each variant labeled.
5. Verify on the matching surface. For a visual decision, screenshot each variant skill and drive the interaction. For a performance or quality decision, observe the thing you are deciding by logging the timing, printing the output, or comparing against ground truth.

**Reply:** the variants explored, the evidence (screenshots for a visual decision, the observed output or timing for a behavioral one), tradeoffs, your recommendation, and the scratch path. Say plainly that the prototype is throwaway.
