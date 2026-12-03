# Loading

```html
<h1>
  Document
</h1>
<button
  id="clickable"
>
  Clicks: 0
</button>
```

# Step 0
browser.window.document.querySelector("#clickable").click()

```diff
-  Clicks: 0
+  Clicks: 1

```

# Step 1
await applyPatch("/!")

```diff
-  Document
+  Patch

```

# Step 2
browser.window.document.querySelector("#clickable").click()

```diff
-  Clicks: 1
+  Clicks: 2

```

# Step 3
const script=await browser.window.fetch("/!",{headers:{"sec-fetch-dest":"script"

