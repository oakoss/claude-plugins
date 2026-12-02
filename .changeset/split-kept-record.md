---
review-cycle: patch
---

The gate now keeps its record in two parts, one for reviews and one for the user's grants and pushes. If one part cannot be read after a reload, only that part is set aside: a damaged grant or push record no longer drops the reviews kept beside it, and the toast names which part was lost. The first session on this version starts both records fresh, once. Kept reviews come back from the plugin's store, but a grant given just before the upgrade does not, so a pending push asks again, and neither does the record of the agent's own pushes, so the first `gh stack` push after the upgrade can ask about a layer it pushed before.
