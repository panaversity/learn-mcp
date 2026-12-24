# Good Tool Design vs Bad Tool Design

## Bad Design

The deliberately bad tool is named `do_stuff`.

It has several design problems:

- Its name does not explain what action it performs.
- Its input field `data` is vague.
- Its input is optional, so the model does not know what information is required.
- It has no description explaining its purpose.
- It provides no structured output schema.

## Good Design

The notes server provides four clearly named tools:

- `list_notes`: Lists saved notes.
- `get_note`: Retrieves one note using its ID.
- `create_note`: Creates a note using a title and content.
- `delete_note`: Deletes a note using its ID.

Each good tool has a clear description, a specific input schema, and structured output where appropriate.

## Why Good Design Works Better

Clear tool names and descriptions help an AI model understand which tool matches the user's request.

Precise schemas tell the model which inputs are required and what values are valid.

Structured outputs make results easier for the model to understand and use in later actions.

The bad tool `do_stuff` does not communicate its purpose, so the model may struggle to select it correctly.

Good tool design improves tool selection, reliability, and predictable behavior.
