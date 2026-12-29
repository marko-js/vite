# Loading

```html
<div
  id="clickable"
>
  Mounted: true Clicks: 0
</div>
<link
  crossorigin=""
  href="/assets/lazy-[hash].css"
  rel="stylesheet"
/>
<script
  async=""
  crossorigin=""
  src="/assets/lazy.load-[hash].marko-[hash].js"
  type="module"
/>
<button
  id="lazy-static"
>
  Static lazy tag
</button>
```

# Step 0
browser.window.document.querySelector("#clickable").click()

```diff
-  Mounted: true Clicks: 0
+  Mounted: true Clicks: 1

```

