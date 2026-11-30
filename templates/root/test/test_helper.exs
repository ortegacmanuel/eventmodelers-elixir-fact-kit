# By default only the tests that pin down the board run: each write slice's
# board scenarios (`decider_test.exs`) and its command's shape
# (`command_test.exs`), each read slice's scenarios (`read_model_test.exs`),
# and the architecture rules (`test/my_app/rules_test.exs`, `Datumo.Rules`).
# Everything else — adapters, processors, utilities — carries
# `@moduletag :extra` and runs by hand with `mix test --include extra`.
# Screens, controllers and plugs get no tests.
ExUnit.start(exclude: [:extra])
