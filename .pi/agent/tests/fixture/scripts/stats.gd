extends Node

var health := 10
var max_health := 10
var items: Array[String] = []


func heal(amount: int) -> void:
	health = min(health + amount, max_health)
