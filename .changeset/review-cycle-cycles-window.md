---
review-cycle: minor
---

The status tool can total a window of review cycles: `cyclesFrom` and `cyclesBefore`, each a UTC day as `YYYY-MM-DD`, keep only the cycles kept on or after the first and before the second, so a change to the review loop can be compared with the cycles before it. Either one adds the rollup without `rollup: true`. A cycle keeps only its UTC day, so in a time zone behind UTC a cycle kept in the evening counts under the next day, and a change made partway through a day splits at a day's edge. A day in any other form fails the rollup's `cycles` with `cyclesError` naming the form, and the rest of the status still answers.
