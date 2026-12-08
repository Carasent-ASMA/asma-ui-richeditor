---
'asma-ui-richeditor': patch
---

Stop embedding `asma-ui-core`'s stylesheet in the package stylesheet. Consumers must load `asma-ui-core/dist/style.css` themselves, as they already do elsewhere. This removes the copied generic `!important` utility rules that raced host-app styles whenever the package stylesheet loaded last (ASMA-9276).
