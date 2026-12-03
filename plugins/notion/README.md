# Notion

Create an internal Notion integration and share the intended project page with it using the page’s Connections menu. Enter the integration token and the root page link in Varin. Notion grants access to shared descendants. Enable Read content for browsing and Update content to append through the Markdown API.

Use notion_pages to browse child pages and expandable sections, then use notion_read for the original text in Markdown and the page link. A large response can be marked truncated by Notion. Choose specific child pages for subsequent reads.

Use notion_append to add a section at the end of the page, or notion_deliver to append a successful run’s final answer. Verify the page before repeating a write when Notion does not confirm it. [Notion Markdown API](https://developers.notion.com/reference/retrieve-page-markdown)
