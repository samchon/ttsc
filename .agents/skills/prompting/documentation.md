# Documentation

These rules govern expository text: documents, instructions, doc comments, records, issues and pull requests.

## Content

### Omission

Delete every sentence whose removal leaves what the reader does or checks unchanged. Never write what the reader already has. That includes what the code, its types or a linked page show, general knowledge of the field and a point the page already made.

### Accuracy

Verify claims, names and references against their sources. Distinguish facts from estimates and inferences. Omit an unverified claim, or mark it unknown when the reader's action depends on it.

### Instructions

State only the conditions, exceptions and checks that change what the reader does. Give a reason only when it changes how the reader applies the rule. Rewrite wording that permits conflicting readings.

### READMEs

A package README introduces the package to its user: what it is, when to use it, installation, the smallest working setup and a link to its guide. Leave internals, protocols and edge cases to the guide.

## Wording

Delete every word whose removal leaves the meaning and grammar intact. Use the shortest wording that keeps the meaning, such as "some" for "a number of".

### Precision

Use one established term per concept and one meaning per term. Define or link unfamiliar terms on first use.

Use each word in its literal, primary sense. Name the object, action or quantity instead of a metaphor, idiom or other figure of speech.

Replace a vague qualifier, such as "where needed", "usually", "large" or "properly", with the condition or value it stands for. Delete a qualifier that stands for nothing.

### Sentences

Make one point per sentence. Split a sentence longer than 25 words.

State the action to take. Prohibit only a named behavior that the action still permits.

### Style

- Avoid stock phrases, repeated openers and promotional adjectives.
- Keep intensifiers, emphasis capitals, bold, em dashes and emoji out of prose.

## Layout

Keep each list item and table row on one source line of at most 80 characters. Count link text without its destination. In a Markdown file, also keep each paragraph on one source line.

### Paragraphs

Use prose when the reader needs the reasoning behind a conclusion or the relationships between points.

Lead each paragraph with its point. Start a new paragraph whenever the topic changes. Saving a line break has no value.

### Lists

Use a list for points that make sense on their own or for steps the reader must follow in order.

A sublist can show a hierarchy or split an item that would exceed 80 characters.

### Tables

Use a table when the reader needs to compare the same details across items. Put an explanation that does not fit its cell in prose after the table.
