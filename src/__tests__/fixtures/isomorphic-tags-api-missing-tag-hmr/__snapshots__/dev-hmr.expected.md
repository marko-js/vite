# Loading

```html
<p>
  Child
</p>
```

# HMR 0 (Reopened)
src/widgets/child-tag.marko: "Child" → "Child <greeting/>"

Transformed: nothing

```
CompileError: Unable to find entry point for [custom tag](https://markojs.com/docs/reference/custom-tag#relative-custom-tags) `<greeting>`. (src/widgets/child-tag.marko:2:11)
  1 | <!-- use tags -->
> 2 | <p>Child <greeting/></p>
    |           ^^^^^^^^ Unable to find entry point for [custom tag](https://markojs.com/docs/reference/custom-tag#relative-custom-tags) `<greeting>`.
  3 |
```

# HMR 1 (Reopened)
src/widgets/greeting.marko: created with "<!-- use tags -->\n<b>Greeting</b>\n"

Transformed:
- client: src/template.client-entry.marko
- ssr: src/tags/layout.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko
- ssr: src/widgets/child-tag.marko
- ssr: src/widgets/greeting.marko

```html
<p>
  Child 
  <b>
    Greeting
  </b>
</p>
```

# HMR 2 (Reopened)
src/widgets/greeting.marko: removed

Transformed: nothing

```
CompileError: Unable to find entry point for [custom tag](https://markojs.com/docs/reference/custom-tag#relative-custom-tags) `<greeting>`. (src/widgets/child-tag.marko:2:11)
  1 | <!-- use tags -->
> 2 | <p>Child <greeting/></p>
    |           ^^^^^^^^ Unable to find entry point for [custom tag](https://markojs.com/docs/reference/custom-tag#relative-custom-tags) `<greeting>`.
  3 |
```

