# A slice's board scenarios as Datumo scenarios (`scenarios.ex`).
#
#     mix run .build-kit/lib/scenarios_from_board.exs "<Slice title>"... [--write]
#     mix run .build-kit/lib/scenarios_from_board.exs --all --write
#
# Reads the slice's `specifications` from `.build-kit/.slices/**/slice.json`
# and writes one `scenario` per specification: the `given` events, the command
# it decides (or the args a view is read with) and what it expects, with the
# board's example values. The slice must be declared in the model first: the
# model says which module each command, event and read model is.
#
# The board's example values are strings. Each is cast to its type: a command
# field (and an event field the command carries) by the command's Ecto schema,
# anything else by the board's field type. A date only the board types (an
# event's own, a view's row) stays the string the board writes: the store keeps
# an event's dates as strings, and what a read model returns isn't typed
# anywhere. A scenario that fails on a date's type is fixed by hand.
#
# A few board spellings mean something:
#
#   * `null` as a view row's (or a query's) example is a field that is there and
#     is nil.
#   * A read-model field drawn with subfields is a record: its keys are the
#     code's atoms, at every level that declares them. Without subfields it's
#     JSON, and its keys stay strings.
#   * A query field the board doesn't type takes a JSON object or list as that
#     term.
#   * A board field finds its struct field however the code spells it
#     (`anadidaEn` finds `:añadida_en`).
#   * A read model that is a copy of a list view's (`linkedId`) is a list too;
#     a scenario that expects nothing of a one-row view expects nil.
#
# Without `--write` it prints the file. Anything it can't place (a field the
# struct doesn't have) is said on stderr. An event of the model's contract
# (`sync-events.cjs` puts the board's there) is used like a produced one, and
# a retired one (`retired/2`) is given as the map FACT appends; a scenario
# naming an event the model has none of these ways is a gap in the board
# (`gap:` on stderr, exit status 1): nothing is written.

defmodule ScenariosFromBoard do
  @slices_dir ".build-kit/.slices"

  def main(args) do
    {flags, titles} = Enum.split_with(args, &String.starts_with?(&1, "--"))
    app = Mix.Project.config()[:app]
    model_module = Application.get_env(app, Datumo.Rules, [])[:model] || fail("no `model:` in config :#{app}, Datumo.Rules")
    slices = model_module.__datumo_model__() |> Datumo.Model.slices() |> Enum.map(&elem(&1, 1))
    jsons = slice_jsons()

    # A repeat's scenarios on the board are its original's (Datumo 0.7.75).
    repeats =
      if function_exported?(Datumo.Model, :repeats, 1),
        do: model_module.__datumo_model__() |> Datumo.Model.repeats() |> Enum.map(&elem(&1, 1)),
        else: []

    base = %{
      app: app,
      slices: slices,
      repeats: repeats,
      jsons: jsons,
      events: events(model_module.__datumo_model__(), slices),
      event_types: event_types(model_module.__datumo_model__(), slices),
      # Retired events are still facts on disk: a view's scenario may give
      # them (the view keeps reading the old records). They have no struct,
      # so they're given as the map FACT appends.
      retired: for(r <- Map.get(model_module.__datumo_model__(), :retired, []), do: r.type),
      fields: field_defs(jsons),
      write?: "--write" in flags
    }

    titles =
      if "--all" in flags,
        do:
          for(
            s <- slices ++ repeats,
            Enum.any?(jsons, &(&1["title"] == s.name and (&1["specifications"] || []) != [])),
            do: s.name
          ),
        else: titles

    if titles == [], do: fail("usage: scenarios_from_board.exs \"<Slice title>\"... [--write] | --all --write")

    failed =
      for title <- titles,
          reason = generate(title, base),
          reason != :ok do
        IO.puts(:stderr, "#{title}: #{reason}")
        title
      end

    if failed != [] and "--all" not in flags, do: System.halt(1)
  end

  # The modules of the model's events: produced by a slice, or in its
  # contract (`event` in a chapter, Datumo 0.7.36).
  defp events(model, slices) do
    contract =
      if function_exported?(Datumo.Model, :contract_events, 1),
        do: for({_, e} <- Datumo.Model.contract_events(model), e.module, do: {e.name, e.module}),
        else: []

    Map.new(contract ++ for(s <- slices, e <- s.produces, e.module, do: {e.name, e.module}))
  end

  # Each event module's field types, as the model declares them on its line:
  # an event module (a struct) doesn't carry them.
  defp event_types(model, slices) do
    contract =
      if function_exported?(Datumo.Model, :contract_events, 1),
        do: for({_, e} <- Datumo.Model.contract_events(model), do: e),
        else: []

    for e <- contract ++ Enum.flat_map(slices, & &1.produces),
        e.module != nil and is_list(e.fields),
        into: %{},
        do: {e.module, Map.new(e.fields, fn {k, t} -> {to_string(k), t} end)}
  end

  # The events a board scenario names, given or expected, that the model
  # doesn't have.
  defp unbuilt(spec, known) do
    for key <- ["given", "then"],
        element <- spec[key] || [],
        element["type"] == "EVENT",
        title = element["title"],
        title != nil and not MapSet.member?(known, title),
        uniq: true,
        do: title
  end

  defp generate(title, base) do
    repeat = Enum.find(base.repeats, &(&1.name == title))
    original = if repeat, do: repeat.repeats, else: title

    slice =
      Enum.find(base.slices, &(&1.name == original)) || throw({:skip, "isn't in the model: declare it first"})

    # A slice can be fetched from two contexts (an older chapter keeps a copy):
    # the one marked Done is the slice, as for the reference model.
    board =
      Enum.find(base.jsons, &(&1["title"] == title and &1["status"] == "Done")) ||
        Enum.find(base.jsons, &(&1["title"] == title)) || throw({:skip, "no slice.json with this title"})

    ctx = Map.merge(base, %{slice: slice, board: board, aliases: MapSet.new(), warnings: []})

    # Every event a scenario names is the model's, produced or in its
    # contract; one that isn't is the board's gap, never a wait.
    known = MapSet.new(Map.keys(base.events) ++ Enum.map(slice.produces, & &1.name) ++ base.retired)
    specs = board["specifications"] || []

    gaps =
      for spec <- specs, missing = unbuilt(spec, known), missing != [] do
        "gap: #{title}: #{inspect(spec["title"])} names #{Enum.join(missing, ", ")}, " <>
          "which the model neither produces nor has in its contract"
      end

    if gaps != [] do
      Enum.each(gaps, &IO.puts(:stderr, &1))
      throw({:skip, "scenarios name events the model doesn't have (gap: above)"})
    end

    {scenarios, ctx} = Enum.map_reduce(specs, ctx, &scenario/2)
    if scenarios == [], do: throw({:skip, "no scenarios on the board"})

    {module, file} = target(slice, base.slices)
    path = "lib/#{base.app}/slices/#{folder(slice)}/#{file}"
    source = render(module, original, scenarios, ctx.aliases)

    ctx.warnings |> Enum.reverse() |> Enum.uniq() |> Enum.each(&IO.puts(:stderr, "warning: #{title}: " <> &1))

    if repeat do
      # Added to the original's scenarios, never replacing them: the ones
      # already there by name stay as they are.
      {added, merged} = append(path, source)

      if base.write? do
        File.write!(path, merged)
        IO.puts("#{path}: #{added} scenario(s) from the repeat #{inspect(title)}")
        # The scaffold commit takes it, with the generators' files.
        IO.puts("paths: #{path}")
      else
        IO.write(merged)
      end
    else
      write_or_print(base, path, source, scenarios)
    end

    :ok
  catch
    {:skip, reason} -> reason
  end

  defp write_or_print(base, path, source, scenarios) do
    if base.write? do
      File.write!(path, source)
      IO.puts("#{path}: #{length(scenarios)} scenario(s)")
      # The scaffold commit takes it, with the generators' files.
      IO.puts("paths: #{path}")
    else
      IO.write(source)
    end
  end

  # The original's scenarios file with the new scenarios (and the aliases
  # they need) added at its end.
  defp append(path, source) do
    existing = File.read!(path)
    have = Regex.scan(~r/^  scenario "(.+)" do$/m, existing) |> Enum.map(&Enum.at(&1, 1)) |> MapSet.new()
    lines = String.split(String.trim_trailing(source), "\n")
    aliases = Enum.filter(lines, &String.starts_with?(&1, "  alias "))
    blocks = scenario_blocks(lines)
    new = Enum.reject(blocks, fn {name, _} -> MapSet.member?(have, name) end)

    old_aliases = existing |> String.split("\n") |> Enum.filter(&String.starts_with?(&1, "  alias ")) |> MapSet.new()
    last = &(&1 |> String.split(".") |> List.last())
    taken = MapSet.new(old_aliases, last)

    clashing = for a <- aliases, a not in old_aliases, MapSet.member?(taken, last.(a)), do: a
    if clashing != [], do: throw({:skip, "its aliases clash with the original's: #{Enum.join(clashing, ", ")}"})

    added_aliases = Enum.reject(aliases, &MapSet.member?(old_aliases, &1))
    ex = existing |> String.trim_trailing() |> String.split("\n")
    at = (ex |> Enum.with_index() |> Enum.filter(fn {l, _} -> String.starts_with?(l, "  alias ") end) |> List.last() |> elem(1)) + 1
    {head, tail} = Enum.split(ex, at)
    {body, ["end"]} = Enum.split(tail, -1)

    merged =
      Enum.join(head ++ added_aliases ++ body ++ Enum.flat_map(new, fn {_, b} -> ["" | b] end) ++ ["end"], "\n")
      |> Code.format_string!(locals_without_parens: Datumo.Model.locals_without_parens())
      |> IO.iodata_to_binary()

    {length(new), merged <> "\n"}
  end

  # [{name, lines}] of the rendered file's `scenario` blocks.
  defp scenario_blocks(lines) do
    {blocks, current} =
      Enum.reduce(lines, {[], nil}, fn line, {blocks, current} ->
        case {Regex.run(~r/^  scenario "(.+)" do$/, line), current} do
          {[_, name], nil} -> {blocks, {name, [line]}}
          {nil, {name, ls}} when line == "  end" -> {[{name, Enum.reverse([line | ls])} | blocks], nil}
          {nil, {name, ls}} -> {blocks, {name, [line | ls]}}
          {nil, nil} -> {blocks, nil}
        end
      end)

    nil = current
    Enum.reverse(blocks)
  end

  defp fail(message) do
    IO.puts(:stderr, "scenarios_from_board: " <> message)
    System.halt(1)
  end

  ## The board

  defp slice_jsons do
    jsons = Path.wildcard("#{@slices_dir}/**/slice.json") |> Enum.map(&(&1 |> File.read!() |> Jason.decode!()))
    names = element_names(jsons)
    Enum.map(jsons, &named_specs(&1, names))
  end

  @element_types %{"commands" => "COMMAND", "events" => "EVENT", "readmodels" => "READMODEL"}

  # A scenario's element can come with its id but no title or type: the
  # element it names, by id, gives them.
  # A copy names its original too (`linkedId`): a scenario may name either.
  # An event that is only context in a chapter (a copy no slice of it
  # produces) is in no slice's `events`, but the views and commands that
  # depend on it name it in their `dependencies`; those are the fallback.
  defp element_names(jsons) do
    own =
      for json <- jsons,
          {key, type} <- @element_types,
          element <- json[key] || [],
          (element["title"] || "") != "",
          id <- Enum.reject([element["id"], element["linkedId"]], &is_nil/1),
          into: %{},
          do: {id, {element["title"], type}}

    depended =
      for json <- jsons,
          key <- Map.keys(@element_types),
          element <- json[key] || [],
          dep <- element["dependencies"] || [],
          (dep["title"] || "") != "" and dep["id"] != nil,
          type = dep["elementType"],
          type in Map.values(@element_types),
          into: %{},
          do: {dep["id"], {dep["title"], type}}

    Map.merge(depended, own)
  end

  defp named_specs(json, names) do
    specs =
      for spec <- json["specifications"] || [] do
        Enum.reduce(~w(given when then), spec, fn key, spec ->
          Map.update(spec, key, [], fn elements -> Enum.map(elements || [], &named(&1, names)) end)
        end)
      end

    Map.put(json, "specifications", specs)
  end

  defp named(%{"title" => title} = element, _names) when title not in [nil, ""], do: element

  defp named(element, names) do
    case names[element["id"]] do
      {title, type} ->
        element
        |> Map.put("title", title)
        |> Map.put("type", if(element["type"] in [nil, ""], do: type, else: element["type"]))

      nil -> element
    end
  end

  # Every element's field definitions, by element id and by title. A copy
  # carries its original's id; the original's definition wins.
  defp field_defs(jsons) do
    elements =
      for json <- jsons,
          key <- ~w(commands events readmodels),
          element <- json[key] || [],
          do: element

    {originals, copies} = Enum.split_with(elements, &(&1["elementCopy"] != true))

    for element <- copies ++ originals, reduce: %{} do
      acc ->
        defs = Map.new(element["fields"] || [], &{&1["name"], &1})
        if defs == %{}, do: acc, else: acc |> Map.put({:id, element["id"]}, defs) |> Map.put({:title, element["title"]}, defs)
    end
  end

  defp defs(ctx, element), do: ctx.fields[{:id, element["id"]}] || ctx.fields[{:title, element["title"]}] || %{}

  ## One scenario

  defp scenario(spec, ctx) do
    {given, ctx} = Enum.map_reduce(Enum.filter(spec["given"] || [], &(&1["type"] == "EVENT")), ctx, &given_event/2)

    {body, ctx} =
      if ctx.slice.type == :state_view, do: view(spec, ctx), else: decision(spec, ctx)

    {%{name: spec["title"], given: given, body: body}, ctx}
  end

  defp given_event(element, ctx) do
    case ctx.events[element["title"]] do
      nil -> {fact_map(element, ctx), ctx}
      module -> event_struct(module, element, nil, ctx)
    end
  end

  # An event no struct carries: the shape FACT appends, its tags from the
  # board's identifier fields.
  defp fact_map(element, ctx) do
    defs = defs(ctx, element)
    fields = present(element)

    data = Enum.map_join(fields, ", ", fn f -> "#{key(f["name"])}: #{value(f["example"], defs[f["name"]], nil, :data)}" end)

    tags =
      for f <- fields,
          d = defs[f["name"]],
          d && (d["idAttribute"] || d["tag"]),
          do: inspect("#{tag_name(f["name"])}:#{f["example"]}")

    ~s(%{type: #{inspect(element["title"])}, data: %{#{data}}, tags: [#{Enum.join(tags, ", ")}]})
  end

  defp event_struct(module, element, command, ctx) do
    defs = defs(ctx, element)
    {pairs, ctx} =
      Enum.flat_map_reduce(present(element), ctx, fn f, ctx ->
        key = field_of(module, f["name"])

        if key do
          type = get_in(ctx, [:event_types, module, key]) || (command && ecto_type(command, key))
          {["#{key}: #{value(f["example"], defs[f["name"]], type, :pattern)}"], ctx}
        else
          {[], warn(ctx, "#{inspect(module)} has no field #{key(f["name"])} (#{element["title"]}.#{f["name"]} on the board)")}
        end
      end)

    {name, ctx} = alias_of(module, ctx)
    {"%#{name}{#{Enum.join(pairs, ", ")}}", ctx}
  end

  defp decision(spec, ctx) do
    command = ctx.slice.command.module
    when_element = Enum.find(spec["when"] || [], &(&1["type"] == "COMMAND")) || %{"fields" => []}
    defs = defs(ctx, when_element)
    {pairs, ctx} =
      Enum.flat_map_reduce(present(when_element), ctx, fn f, ctx ->
        key = field_of(command, f["name"])

        if key,
          do: {["#{key}: #{value(f["example"], defs[f["name"]], ecto_type(command, key), :input)}"], ctx},
          else: {[], warn(ctx, "#{inspect(command)} has no field #{key(f["name"])}")}
      end)

    # A generated field (an id, a timestamp) travels on the command, but the
    # board writes its example only on the event `then` produces: take it
    # from there.
    given_keys = Enum.map(present(when_element), &field_of(command, &1["name"]))

    generated =
      for element <- spec["then"] || [],
          element["type"] == "EVENT",
          f <- present(element),
          k = field_of(command, f["name"]),
          k != nil and k not in given_keys,
          uniq: true,
          do: {k, f}

    pairs =
      pairs ++
        for {k, f} <- Enum.uniq_by(generated, &elem(&1, 0)),
            do: "#{k}: #{value(f["example"], nil, ecto_type(command, k), :input)}"

    {name, ctx} = alias_of(command, ctx)
    decide = "%#{name}{#{Enum.join(pairs, ", ")}}"

    {expect, ctx} =
      case Enum.find(spec["then"] || [], &(&1["type"] == "SPEC_ERROR")) do
        nil ->
          {events, ctx} =
            spec["then"]
            |> Kernel.||([])
            |> Enum.filter(&(&1["type"] == "EVENT"))
            |> Enum.map_reduce(ctx, fn element, ctx ->
              # The slice's own event first: two slices may write events of
              # the same name, each its own module.
              own = Enum.find_value(ctx.slice.produces, &(&1.name == element["title"] && &1.module))

              case own || ctx.events[element["title"]] do
                nil -> {"_", warn(ctx, "#{element["title"]}: no slice of the model produces it")}
                module -> event_struct(module, element, command, ctx)
              end
            end)

          {"{:ok, [#{Enum.join(events, ", ")}]}", ctx}

        error ->
          refusal(error["description"], spec["title"], ctx)
      end

    {"decide #{decide}\nexpect #{expect}", ctx}
  end

  # A board error (Datumo 0.7.108): `reason — the words a person reads`, a
  # blank line, then why the step refuses. The atom first; the words become
  # `says:`, the paragraphs after the blank line `because:`.
  defp refusal(description, title, ctx) do
    [first | rest] = String.split(String.trim(description || ""), ~r/\n\s*\n/, parts: 2)
    because = rest |> Enum.join() |> one_line()

    case Regex.run(~r/^([\p{Ll}_][\p{Ll}0-9_]*[?!]?)(?:$|\s*[:—–-]\s*(.*))/su, String.trim(first)) do
      nil ->
        {"{:error, _}", warn(ctx, "#{title}: the SPEC_ERROR's description doesn't start with an atom: #{inspect(description)}")}

      [_ | found] ->
        [reason | words] = found
        says = words |> Enum.join() |> one_line() |> unquote_words()
        {said, ctx} = said(ctx, reason, says, because, title)

        options =
          [if(said, do: ", says: #{inspect(said)}"), if(because != "", do: ", because: #{inspect(because)}")]
          |> Enum.join()

        {"{:error, :#{reason}}" <> options, ctx}
    end
  end

  # The words a slice gives a reason: one sentence, warned when missing,
  # different, or more like an explanation than words for a screen.
  defp said(ctx, reason, says, because, title) do
    seen = Map.get(ctx, :said, %{})

    ctx =
      cond do
        says == "" ->
          warn(ctx, "#{title}: :#{reason} has no words on the board: write `says:` in the scenario (board: `#{reason} — words`)")

        Map.has_key?(seen, {reason, :says}) and seen[{reason, :says}] != says ->
          warn(ctx, "#{title}: :#{reason} has other words in another scenario: #{inspect(seen[{reason, :says}])}; a reason has one sentence in a slice")

        String.contains?(says, "`") or length(String.split(says)) > 25 ->
          warn(ctx, "#{title}: :#{reason}'s words read like an explanation: a person reads them; an explanation goes after a blank line (because:)")

        true ->
          ctx
      end

    ctx =
      if because != "" and Map.has_key?(seen, {reason, :because}) and seen[{reason, :because}] != because,
        do: warn(ctx, "#{title}: :#{reason} has another because in another scenario; a reason has one in a slice"),
        else: ctx

    seen =
      seen
      |> then(&if(says != "", do: Map.put_new(&1, {reason, :says}, says), else: &1))
      |> then(&if(because != "", do: Map.put_new(&1, {reason, :because}, because), else: &1))

    {if(says == "", do: nil, else: says), Map.put(ctx, :said, seen)}
  end

  defp one_line(text), do: text |> String.split() |> Enum.join(" ")

  # One pair of quotes around the words is the board's, not theirs.
  defp unquote_words(text) do
    case Regex.run(~r/^(?:«(.*)»|"(.*)"|“(.*)”)$/su, text) do
      nil -> text
      [_ | groups] -> groups |> Enum.reject(&(&1 == "")) |> List.first() || text
    end
  end

  defp view(spec, ctx) do
    query = Enum.find(spec["when"] || [], &(&1["type"] == "QUERY")) || %{"fields" => []}
    query_defs = defs(ctx, query)

    args =
      case present(query) do
        [] -> inferred_args(ctx.slice.read_model.module, spec, ctx)
        [f] -> query_value(f["example"], query_defs[f["name"]])
        fs -> "%{" <> Enum.map_join(fs, ", ", &"#{key(&1["name"])}: #{query_value(&1["example"], query_defs[&1["name"]])}") <> "}"
      end

    # A scenario that expects nothing may draw no read model: the slice's own.
    read_model =
      Enum.find(spec["then"] || [], &(&1["type"] == "READMODEL")) ||
        if(spec["expectEmptyList"], do: Enum.find(ctx.board["readmodels"] || [], %{}, &(!&1["elementCopy"])), else: %{})
    rm_defs = defs(ctx, read_model)
    # A list of rows: a read model drawn as a list element (a to-do list), or
    # one the board gives several rows of. A field drawn as a List is a list
    # inside the one row.
    list? = list_element?(read_model, ctx) or length(spec["examples"] || []) > 1

    # A list's rows may be drawn as the subfields of its one List field.
    row_defs =
      if list?,
        do: Map.merge(for({_, d} <- rm_defs, d["cardinality"] == "List", s <- d["subfields"] || [], into: %{}, do: {s["name"], s}), rm_defs),
        else: rm_defs

    rows =
      for example <- spec["examples"] || [],
          row = Map.take(example, Map.keys(row_defs)),
          row != %{},
          do: "%{" <> Enum.map_join(Enum.sort(row), ", ", fn {k, v} -> "#{key(k)}: #{value(v, row_defs[k], nil, :row)}" end) <> "}"

    single =
      case present(read_model) do
        [] -> nil
        fs -> "%{" <> Enum.map_join(fs, ", ", &"#{key(&1["name"])}: #{value(&1["example"], rm_defs[&1["name"]], nil, :row)}") <> "}"
      end

    expect =
      cond do
        # A list with no rows, or a one-row view with none: nothing to show.
        spec["expectEmptyList"] -> if(list?, do: "[]", else: "nil")
        list? and rows == [] and single != nil -> "[#{single}]"
        list? and rows == [] -> ":no_rows_on_the_board"
        list? -> "[#{Enum.join(rows, ", ")}]"
        rows != [] -> hd(rows)
        single -> single
        true -> "_"
      end

    ctx =
      if expect in ["_", ":no_rows_on_the_board"],
        do: warn(ctx, "#{spec["title"]}: the board has no rows to expect"),
        else: ctx
    {"read #{args}\nexpect #{expect}", ctx}
  end

  # A query field the board doesn't type: a JSON object or list is that term
  # (the versions in force, `{"ofac_sdn": "2026-10-22"}`), anything else as usual.
  defp query_value(example, nil) when is_binary(example) do
    case Jason.decode(example) do
      {:ok, term} when is_map(term) or is_list(term) -> json(example)
      _ -> value(example, nil, nil, :input)
    end
  end

  defp query_value(example, def), do: value(example, def, nil, :input)

  defp list_element?(read_model, ctx) do
    Enum.any?(ctx.jsons, fn json ->
      Enum.any?(
        json["readmodels"] || [],
        &(read_model["id"] in [&1["id"], &1["linkedId"]] and &1["listElement"] == true)
      )
    end)
  end

  # The board draws no QUERY: the args are what the read model's `query/1`
  # names (`parcela_id`, `{lote_id, _hoy}`), each taken from the first field
  # of that name in the scenario's `given` events; `nil` for an ignored one
  # (`_sin_clave`) or one no event carries.
  defp inferred_args(read_model, spec, ctx) do
    examples =
      for element <- spec["given"] || [],
          f <- present(element),
          reduce: %{},
          do: (acc -> Map.put_new(acc, key(f["name"]), {f, defs(ctx, element)[f["name"]]}))

    arg = fn
      {name, _, ctx_} when is_atom(name) and is_atom(ctx_) ->
        case {Atom.to_string(name), examples[Atom.to_string(name)]} do
          {"_" <> _, _} -> "nil"
          {_, nil} -> "nil"
          {_, {f, def}} -> value(f["example"], def, nil, :input)
        end

      _other ->
        "nil"
    end

    case query_args(read_model) do
      {:{}, _, parts} -> "{" <> Enum.map_join(parts, ", ", arg) <> "}"
      {a, b} -> "{#{arg.(a)}, #{arg.(b)}}"
      {:%{}, _, pairs} -> "%{" <> Enum.map_join(pairs, ", ", fn {k, v} -> "#{k}: #{arg.(v)}" end) <> "}"
      nil -> "nil"
      single -> arg.(single)
    end
  end

  # The first `query/1` clause's argument, from the read model's source.
  defp query_args(read_model) do
    with source when is_list(source) <- read_model.module_info(:compile)[:source],
         {:ok, ast} <- source |> List.to_string() |> File.read!() |> Code.string_to_quoted() do
      {_, found} =
        Macro.prewalk(ast, nil, fn
          {:def, _, [{:query, _, [arg]} | _]} = node, nil -> {node, arg}
          {:def, _, [{:when, _, [{:query, _, [arg]} | _]} | _]} = node, nil -> {node, arg}
          node, acc -> {node, acc}
        end)

      found
    else
      _ -> nil
    end
  end

  # Fields with an example; a field left blank isn't pinned down.
  defp present(element), do: Enum.filter(element["fields"] || [], &(&1["example"] not in [nil, ""]))

  ## Values

  defp ecto_type(module, key) do
    if function_exported?(module, :__schema__, 2),
      do: module.__schema__(:type, String.to_existing_atom(key))
  end

  # `use`: :input (a command or read args), :pattern (an event in `given` or
  # `expect`), :data (a FACT map's data), :row (a view's row).
  # A view row's example is JSON already: a number or a boolean stays one.
  # A whole number in a field drawn as a Double is a float.
  # `null` on the board is a field the row has, and it's nil.
  defp value("null", _def, _ecto, use) when use in [:row, :input], do: "nil"

  defp value(example, _def, _ecto, :row) when is_float(example) and example == 0, do: "+0.0"

  defp value(example, %{"type" => "Double"} = def, ecto, :row) when is_integer(example),
    do: value(example / 1, def, ecto, :row)

  # A field the board draws with subfields is a record: its rows' keys are
  # the code's (`iucnCat` → :iucn_cat), at every level that declares them.
  # Without subfields it's JSON, and its keys stay strings.
  defp value(example, %{"subfields" => [_ | _]} = def, _ecto, :row) do
    case if(is_binary(example), do: Jason.decode(example), else: {:ok, example}) do
      {:ok, term} when is_list(term) or is_map(term) -> record(term, def)
      _ -> inspect(example)
    end
  end

  defp value(example, _def, _ecto, :row) when not is_binary(example),
    do: inspect(example, limit: :infinity, printable_limit: :infinity)

  defp value(example, def, ecto, :row), do: do_value(example, def, ecto, :row)
  defp value(example, def, ecto, use), do: do_value(to_string(example), def, ecto, use)

  defp do_value(example, def, ecto, use) do

    # A date only the board types stays a string in an event (the store keeps
    # it so) and in a view's row.
    as_string? = use == :row or (use == :pattern and ecto == nil)

    case ecto || board_type(def) do
      :date -> if as_string?, do: inspect(example), else: sigil("D", example, &Date.from_iso8601/1)
      t when t in [:utc_datetime, :utc_datetime_usec] -> if as_string?, do: inspect(example), else: sigil("U", example, &DateTime.from_iso8601/1)
      t when t in [:naive_datetime, :naive_datetime_usec] -> if as_string?, do: inspect(example), else: sigil("N", example, &NaiveDateTime.from_iso8601/1)
      :integer -> number(example, &Integer.parse/1)
      :float -> number(example, &Float.parse/1)
      :boolean -> if example in ~w(true false), do: example, else: inspect(example)
      :decimal -> if use in [:input, :data], do: ~s|Decimal.new(#{inspect(example)})|, else: "_"
      {:array, _} -> list(example)
      :list -> list(example)
      t when t in [:map, :json] -> json(example)
      _ -> inspect(example)
    end
  end

  defp board_type(nil), do: :string

  defp board_type(def) do
    case {def["type"], def["cardinality"]} do
      {"Custom", _} -> :json
      {"Int", "Single"} -> :integer
      {"Double", "Single"} -> :float
      {"Boolean", "Single"} -> :boolean
      {"Date", "Single"} -> :date
      {_, "List"} -> :list
      _ -> :string
    end
  end

  defp sigil(letter, example, parse) do
    case parse.(example) do
      {:ok, _} -> "~#{letter}[#{example}]"
      {:ok, _, _} -> "~#{letter}[#{example}]"
      _ -> inspect(example)
    end
  end

  defp number(example, parse) do
    case parse.(example) do
      {n, ""} when n == 0 and is_float(n) -> "+0.0"
      {n, ""} -> inspect(n)
      _ -> inspect(example)
    end
  end

  # A list's example is JSON, or the values separated by commas; a blank one
  # (a view's row where the board leaves the cell empty) is `nil`.
  defp list(""), do: "nil"

  defp list(example) do
    case Jason.decode(example) do
      {:ok, term} when is_list(term) or is_map(term) ->
        inspect(term, limit: :infinity, printable_limit: :infinity)

      _ ->
        example |> String.split(",", trim: true) |> Enum.map(&String.trim/1) |> inspect(limit: :infinity, printable_limit: :infinity)
    end
  end

  defp record(list, def) when is_list(list), do: "[" <> Enum.map_join(list, ", ", &record(&1, def)) <> "]"

  defp record(map, def) when is_map(map) do
    subs = Map.new(def["subfields"] || [], &{&1["name"], &1})

    "%{" <>
      Enum.map_join(Enum.sort_by(map, &key(elem(&1, 0))), ", ", fn {k, v} ->
        sub = subs[k] || Enum.find_value(subs, fn {n, d} -> key(n) == key(k) && d end)

        rendered =
          cond do
            sub != nil and (sub["subfields"] || []) != [] and (is_map(v) or is_list(v)) -> record(v, sub)
            sub != nil and sub["type"] == "Double" and is_integer(v) -> inspect(v / 1)
            true -> inspect(v, limit: :infinity, printable_limit: :infinity)
          end

        "#{key(k)}: #{rendered}"
      end) <> "}"
  end

  defp record(other, _def), do: inspect(other, limit: :infinity, printable_limit: :infinity)

  defp json(example) do
    case Jason.decode(example) do
      {:ok, term} when is_list(term) or is_map(term) -> inspect(term, limit: :infinity, printable_limit: :infinity)
      _ -> inspect(example)
    end
  end

  # `bookId` → :book_id, as the code names it.
  defp key(name) do
    name
    |> String.normalize(:nfd)
    |> String.replace(~r/\p{Mn}/u, "")
    |> Macro.underscore()
    |> String.replace(~r/[^a-z0-9_]/, "_")
  end

  # The struct field a board field names, as the code spells it: `añadidaEn`
  # is `:añadida_en`, and `anadidaEn` would find it too. nil when there's none.
  defp field_of(module, name) do
    k = key(name)
    module |> struct() |> Map.keys() |> Enum.map(&to_string/1) |> Enum.find(&(key(&1) == k))
  end

  # `bookId` → "book", as Datumo.Event names a tag.
  defp tag_name(name), do: name |> key() |> String.replace_suffix("_id", "")

  ## The file

  # A placeholder, resolved when the file is rendered: the last segment, or the
  # whole name when two modules share it.
  defp alias_of(module, ctx), do: {"@@#{inspect(module)}@@", %{ctx | aliases: MapSet.put(ctx.aliases, module)}}

  defp warn(ctx, message), do: %{ctx | warnings: [message | ctx.warnings]}

  defp folder(slice) do
    (slice.decider || slice.read_model.module) |> Module.split() |> Enum.at(-2) |> Macro.underscore()
  end

  # Its folder's `Scenarios`, unless another slice of the model lives in the
  # same folder (one read model on two screens): the folder's own slice (its
  # title is the folder's name, or else the first) keeps `scenarios.ex`, the
  # others get `<their title>_scenarios.ex`.
  defp target(slice, slices) do
    sharing = Enum.filter(slices, &((&1.decider || &1.read_model) && folder(&1) == folder(slice)))
    owner = Enum.find(sharing, &(title_folder(&1.name) == folder(slice))) || hd(sharing)
    namespace = scenarios_namespace(slice)

    if owner.name == slice.name do
      {Module.concat(namespace, Scenarios), "scenarios.ex"}
    else
      own = title_folder(slice.name)
      {Module.concat(namespace, Macro.camelize(own) <> "Scenarios"), own <> "_scenarios.ex"}
    end
  end

  # "Lend a book" → lend_a_book, accents dropped: the blueprint's folder name.
  defp title_folder(title) do
    title
    |> String.normalize(:nfd)
    |> String.replace(~r/\p{Mn}/u, "")
    |> String.downcase()
    |> String.replace(~r/[^a-z0-9]+/, "_")
    |> String.trim("_")
  end

  defp scenarios_namespace(slice) do
    (slice.decider || slice.read_model.module) |> Module.split() |> Enum.drop(-1) |> Module.concat()
  end

  defp render(module, title, scenarios, aliases) do
    by_last = Enum.group_by(aliases, &(&1 |> Module.split() |> List.last()))
    clashing = for {_, ms} <- by_last, length(ms) > 1, m <- ms, into: MapSet.new(), do: m
    short = MapSet.difference(aliases, clashing)

    alias_lines = short |> Enum.sort() |> Enum.map_join("\n", &"alias #{inspect(&1)}")

    body =
      Enum.map_join(scenarios, "\n\n", fn s ->
        given = if s.given == [], do: "", else: "given [#{Enum.join(s.given, ", ")}]\n"
        "scenario #{inspect(s.name)} do\n#{given}#{s.body}\nend"
      end)

    body =
      Regex.replace(~r/@@([\w.]+)@@/, body, fn _, name ->
        m = Module.concat([name])
        if MapSet.member?(short, m), do: m |> Module.split() |> List.last(), else: name
      end)

    """
    defmodule #{inspect(module)} do
    use Datumo.Model.Scenarios, slice: #{inspect(title)}

    #{alias_lines}

    #{body}
    end
    """
    # OTP 27 matches 0.0 only as +0.0, and says so on every pattern.
    |> String.replace(~r/(?<![\w.+\-])0\.0(?![\d])/, "+0.0")
    |> Code.format_string!(locals_without_parens: Datumo.Model.locals_without_parens())
    |> IO.iodata_to_binary()
    |> Kernel.<>("\n")
  end
end

ScenariosFromBoard.main(System.argv())
