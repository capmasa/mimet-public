# Find the one line behind a repeatedly clicked button

A small exercise you can run in Claude Code or Cursor without an account. The landing page and all 40 sessions are **synthetic**: they show the method, not results from a real site.

日本語の解説: https://zenn.dev/mimet/articles/repeated-clicks-to-code

## Try it

```bash
git clone https://github.com/capmasa/mimet-public
cd mimet-public/examples/repeated-clicks
```

Open the folder in Claude Code or Cursor and paste:

```text
Behavior data for the landing page in lp/ is in events.json.
Show how many sessions tried the same action 3 or more times, with the total number of sessions. If there are few examples, say so.
Separate what was observed from your guess about the cause.
Then find the code for that part of the page, propose the smallest possible fix, and give one reason not to make it.
Do not change any code yet.
```

## Check the answer

```bash
python3 count.py
```

Expected: 9 of 40 sessions (22.5%) clicked the pricing button three or more times in total, and 2 of those 9 went on to sign up. In `lp/index.html`, that "button" is a `div` with no click handler.

## Use it on your own site

You need behavior data your editor can read. With mimet, add the tracker tag to a public page, connect the MCP server, and ask the same question about the last 7 days. The tag sends behavior data and on-page copy to mimet, so tell your visitors and obtain any consent you need.

[Set up mimet](https://mimet.dev/?utm_source=github&utm_medium=docs&utm_campaign=g01&utm_content=repeated_clicks#setup)
