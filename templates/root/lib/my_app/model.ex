defmodule MyApp.Model do
  @moduledoc """
  The event model: every built slice, declared in the board's words as it is
  built (`.build-kit/CLAUDE.md`, "Building a slice"). Checked when it compiles
  (`Datumo.Model`); `mix datumo.validate` compares it with the board's
  reference model (`node .build-kit/lib/datumo-reference.cjs`).
  """
  use Datumo.Model, name: "MyApp"
end
