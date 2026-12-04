defmodule MyApp.Application do
  # See https://elixir.hexdocs.pm/Application.html
  # for more information on OTP Applications
  @moduledoc false

  use Application

  @impl true
  def start(_type, _args) do
    fact_path = Application.get_env(:my_app, :fact_path, "data/fact_db")

    children = [
      MyAppWeb.Telemetry,
      {DNSCluster, query: Application.get_env(:my_app, :dns_cluster_query) || :ignore},
      {Phoenix.PubSub, name: MyApp.PubSub},
      # Start a worker by calling: MyApp.Worker.start_link(arg)
      # {MyApp.Worker, arg},
      # Start to serve requests, typically the last entry
      # The event store: files, no database. Before the Endpoint, so nothing can
      # serve a request against a store that isn't up.
      {Fact.Supervisor, databases: [fact_path]},
      # The automations of the model (`lib/my_app/model.ex`): one
      # `Datumo.Processor` each, for every automation whose processor uses it.
      {Datumo.App,
       model: MyApp.Model, store: &fact_db/0, config: Application.get_env(:my_app, Datumo.App, [])},
      MyAppWeb.Endpoint
    ]

    # See https://elixir.hexdocs.pm/Supervisor.html
    # for other strategies and supported options
    opts = [strategy: :one_for_one, name: MyApp.Supervisor]
    Supervisor.start_link(children, opts)
  end

  @doc "The FACT database id, once the store can take an append."
  def fact_db, do: Datumo.Store.Fact.database_id!("fact_db")

  # Tell Phoenix to update the endpoint configuration
  # whenever the application is updated.
  @impl true
  def config_change(changed, _new, removed) do
    MyAppWeb.Endpoint.config_change(changed, removed)
    :ok
  end
end
