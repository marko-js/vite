# Loading (Build Failed)

```
Build failed with 1 error:

[plugin marko-vite:pre] src/template.marko:3:3
CompileError: Unable to find entry point for [custom tag](https://markojs.com/docs/reference/custom-tag#relative-custom-tags) `<greeting>`. (src/template.marko:3:4)
  1 | <div#page>
  2 |   <child-tag/>
> 3 |   <greeting/>
    |    ^^^^^^^^ Unable to find entry point for [custom tag](https://markojs.com/docs/reference/custom-tag#relative-custom-tags) `<greeting>`.
  4 | </div>
  5 |
```

# Change 0 (Rebuilt)
src/tags/greeting.marko: created with "<b>Greeting</b>\n"

```html
<div
  id="page"
>
  <span>
    Child
  </span>
  <b>
    Greeting
  </b>
</div>
```

