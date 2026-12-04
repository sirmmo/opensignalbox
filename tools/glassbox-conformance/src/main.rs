//! Reads GlassBox scenarios and prints the state after each tick as JSON, using the real crate.
//!
//! A scenario file is a header, a line `---`, then the GlassBox script:
//!
//! ```text
//! places 5                  # how many places
//! edge 0 1                  # neighbours (both ways), in order
//! accounts 2
//! unitdef farm Farm         # unit definitions, before the script is compiled
//! mapdef A decay 0.5 diffuse 0.5 min 0 max 100
//! resource Product agent reach 3 private
//! unit farm 0 1             # a unit: definition, place, account
//! map Soil 0 2              # a map value at a place
//! account 1 Cash 5          # a global resource in an account
//! stock 0 Flour 2           # a local resource held by a unit
//! factor 2 0.5              # a place's output factor
//! steps 3
//! ```
use glassbox::{compile, step, MapDef, ResourceDef, Rules, Scope, State};
use std::fmt::Write;

fn num(w: &str) -> f64 {
    w.parse().expect("a number")
}

fn list(v: &[f64]) -> String {
    let parts: Vec<String> = v.iter().map(|x| fmt(*x)).collect();
    format!("[{}]", parts.join(","))
}

fn fmt(x: f64) -> String {
    if x.is_infinite() {
        return if x > 0.0 {
            "\"inf\"".into()
        } else {
            "\"-inf\"".into()
        };
    }
    // Shortest round-trip form; JSON readers get the same double back.
    format!("{x:?}")
}

fn run(path: &str) -> String {
    let text = std::fs::read_to_string(path).expect("scenario");
    let (head, script) = text.split_once("\n---\n").expect("a --- line");
    let mut rules = Rules::default();
    let mut places = 0;
    let mut accounts = 1;
    let mut edges: Vec<(usize, usize)> = Vec::new();
    let mut later: Vec<Vec<String>> = Vec::new();
    let mut steps = 1;
    for line in head.lines() {
        let w: Vec<String> = line
            .split('#')
            .next()
            .unwrap()
            .split_whitespace()
            .map(str::to_string)
            .collect();
        if w.is_empty() {
            continue;
        }
        match w[0].as_str() {
            "places" => places = w[1].parse().unwrap(),
            "accounts" => accounts = w[1].parse().unwrap(),
            "edge" => edges.push((w[1].parse().unwrap(), w[2].parse().unwrap())),
            "steps" => steps = w[1].parse().unwrap(),
            "unitdef" => {
                rules.declare_unit(&w[1], &w[2]);
            }
            "mapdef" => {
                let mut d = MapDef::new(&w[1]);
                for kv in w[2..].chunks(2) {
                    match kv[0].as_str() {
                        "decay" => d.decay = num(&kv[1]),
                        "diffuse" => d.diffuse = num(&kv[1]),
                        "min" => d.min = num(&kv[1]),
                        "max" => d.max = num(&kv[1]),
                        k => panic!("mapdef {k}"),
                    }
                }
                rules.maps.push(d);
            }
            "resource" => {
                let mut r = ResourceDef {
                    id: w[1].clone(),
                    scope: Scope::parse(&w[2]).unwrap(),
                    reach: 6,
                    private: false,
                };
                let mut i = 3;
                while i < w.len() {
                    match w[i].as_str() {
                        "reach" => {
                            r.reach = w[i + 1].parse().unwrap();
                            i += 1;
                        }
                        "private" => r.private = true,
                        k => panic!("resource {k}"),
                    }
                    i += 1;
                }
                rules.resources.push(r);
            }
            _ => later.push(w),
        }
    }
    let compiled = compile(&mut rules, path, script, &[]);
    let mut out = String::new();
    let (warnings, _) = match compiled {
        Ok(x) => x,
        Err(e) => {
            write!(out, "{{\"error\":{:?},\"line\":{}}}", e.message, e.line).unwrap();
            return out;
        }
    };
    let mut graph = vec![Vec::new(); places];
    for (a, b) in edges {
        graph[a].push(b);
        graph[b].push(a);
    }
    let mut s = State::new(&rules, places, accounts);
    for w in &later {
        match w[0].as_str() {
            "unit" => {
                let def = rules.unit(&w[1]).expect("unit def");
                s.add_unit(&rules, def, w[2].parse().unwrap(), w[3].parse().unwrap());
            }
            "map" => {
                let m = rules.map(&w[1]).expect("map");
                s.maps[m][w[2].parse::<usize>().unwrap()] = num(&w[3]);
            }
            "account" => {
                let r = rules.resource(&w[2]).expect("resource");
                s.accounts[w[1].parse::<usize>().unwrap()][r] = num(&w[3]);
            }
            "stock" => {
                let r = rules.resource(&w[2]).expect("resource");
                s.units[w[1].parse::<usize>().unwrap()].stock[r] = num(&w[3]);
            }
            "factor" => s.factor[w[1].parse::<usize>().unwrap()] = num(&w[2]),
            k => panic!("unknown header line {k}"),
        }
    }
    let mut ticks = Vec::new();
    for _ in 0..steps {
        step(&rules, &graph, &mut s);
        let mut t = String::new();
        let maps: Vec<String> = s.maps.iter().map(|m| list(m)).collect();
        let accs: Vec<String> = s.accounts.iter().map(|a| list(a)).collect();
        let units: Vec<String> = s
            .units
            .iter()
            .map(|u| {
                format!(
                    "{{\"stock\":{},\"satisfaction\":{}}}",
                    list(&u.stock),
                    fmt(u.satisfaction)
                )
            })
            .collect();
        write!(
            t,
            "{{\"maps\":[{}],\"accounts\":[{}],\"units\":[{}],\"metrics\":{},\"delivered\":{},\"undelivered\":{}}}",
            maps.join(","), accs.join(","), units.join(","), list(&s.metrics), list(&s.delivered), list(&s.undelivered)
        )
        .unwrap();
        ticks.push(t);
    }
    let ids = |v: Vec<&str>| {
        v.iter()
            .map(|x| format!("{x:?}"))
            .collect::<Vec<_>>()
            .join(",")
    };
    write!(
        out,
        "{{\"maps\":[{}],\"resources\":[{}],\"metrics\":[{}],\"warnings\":{},\"ticks\":[{}]}}",
        ids(rules.maps.iter().map(|m| m.id.as_str()).collect()),
        ids(rules.resources.iter().map(|r| r.id.as_str()).collect()),
        ids(rules.metrics.iter().map(String::as_str).collect()),
        warnings.len(),
        ticks.join(",")
    )
    .unwrap();
    out
}

fn main() {
    // The scenarios in byte order of their names: a shell's glob sorts by the machine's locale,
    // so the same command lists them differently on different machines.
    let mut paths: Vec<String> = std::env::args().skip(1).collect();
    paths.sort_by_key(|p| std::path::Path::new(p).file_name().map(|n| n.to_owned()));
    let mut parts = Vec::new();
    for path in paths {
        let name = std::path::Path::new(&path)
            .file_name()
            .unwrap()
            .to_string_lossy()
            .to_string();
        parts.push(format!("{:?}:{}", name, run(&path)));
    }
    println!(
        "{{\"crate\":\"glassbox 0.1.0\",\"scenarios\":{{{}}}}}",
        parts.join(",")
    );
}
